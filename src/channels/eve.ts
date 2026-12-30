import { createHash } from "node:crypto";
import { type Client, WorkflowNotFoundError, WorkflowUpdateFailedError } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { claimTool, pendingInteractions, submitToolResult, withdrawMessage } from "../client.js";
import { clientJson, clientToolDeclarations, CLIENT_TOOL_BYTES } from "../client-tool-schema.js";
import { TEVE_CREATE_OPERATION_ID, TEVE_CREATE_OPERATION_PATH, TEVE_CREATE_OPERATION_SCOPE } from "../http-client.js";
import { identified, usesRespondUpdate } from "../interactions.js";
import { readSessionStream } from "../session-stream.js";
import { taskOwner } from "../execution/tasks/table.js";
import { CLIENT_TOOL_CLAIM_HEX, clientToolResultKind, utf8Length, validateEphemeralContext } from "../shared.js";
import { boundTask } from "../subagents/read.js";
import { DEFAULT_TASK_QUEUE, EVENTS_QUERY, READ_FROM_QUERY, type EventsPage, type ReadFrom } from "../types.js";
import {
  EVE_OBSERVATION_KEY_HEADER, localObservationKey, type DescendantHop,
} from "../vendor/eve/protocol/descendant-observation.js";
import { sessionAuthFromResult } from "../vendor/eve/channel/auth/result.js";
import {
  EVE_DESCENDANT_STREAM_ROUTE_PATTERN,
  EVE_HEALTH_ROUTE_PATH,
  EVE_SESSION_CANCEL_ROUTE_PATTERN,
  EVE_SESSION_CLEAR_ROUTE_PATTERN,
  EVE_SESSION_COMPACT_ROUTE_PATTERN,
  EVE_SESSION_END_ROUTE_PATTERN,
  EVE_SESSION_RESET_ROUTE_PATTERN,
  EVE_SESSION_ROUTE_PATH,
  EVE_SESSION_ROUTE_PATTERN,
  EVE_SESSION_STREAM_ROUTE_PATTERN,
  EVE_SUBAGENT_STREAM_ROUTE_PATTERN,
} from "../vendor/eve/protocol/routes.js";
import {
  EVE_MESSAGE_STREAM_CONTENT_TYPE,
  EVE_MESSAGE_STREAM_FORMAT,
  EVE_MESSAGE_STREAM_VERSION,
  EVE_SESSION_ID_HEADER,
  EVE_STREAM_FORMAT_HEADER,
  EVE_STREAM_TAIL_INDEX_HEADER,
  EVE_STREAM_VERSION_HEADER,
} from "../vendor/eve/protocol/session-http.js";
import { type AuthFn, HttpError, routeAuth } from "../vendor/eve/public/channels/auth.js";
import { type JsonObject, parseJsonObject } from "../vendor/eve/shared/json.js";
import type { Answer } from "../vendor/eve/shared/input.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import { readBoundedRequestBytes } from "./server.js";
import { matchPath, scoped } from "./routing.js";
import { forwardedPrincipal, type ForwardedSessionPrincipal, type TrustedForwarders } from "./forwarded-principal.js";
import {
  currentSessionHost, forwardedMemberKey, isChannelSessionId, isOwnSession, operationDeliveryId, operationSessionToken, sessionOperations, withSessionHost, type SessionHost,
} from "./session.js";
import { sessionLineTranslator } from "./session-lines.js";
import {
  attachRouteSessionCreator,
  type Channel,
  defineChannel,
  type RouteDefinition,
  type SessionRouteArgs,
  readRouteSessionCreator,
  type SessionAuthContext,
  SessionNotActiveError,
  type TurnPolicy,
} from "./shims/channel.js";

export type { ForwardedSessionPrincipal, TrustedForwarders } from "./forwarded-principal.js";

export type ClientContextValue = string | readonly string[] | JsonObject;

export interface EveMessageContext {
  readonly eve: {
    readonly caller: SessionAuthContext;
    readonly clientContext?: ClientContextValue;
    readonly request: Request;
    readonly sessionId?: string;
    readonly turnPolicy?: TurnPolicy;
  };
}

export interface EveMessageResult {
  readonly auth: SessionAuthContext | null;
  readonly clientContext?: ClientContextValue;
  readonly turnPolicy?: TurnPolicy;
}

export const defaultEveAuth = (ctx: EveMessageContext) => ctx.eve.caller;

export interface EveChannelConfig {
  readonly onMessage?: (ctx: EveMessageContext, message: MessageContent) => EveMessageResult | Promise<EveMessageResult>;
  /** The first policy that authenticates the caller wins. The health route is public. */
  readonly auth: AuthFn<Request> | readonly AuthFn<Request>[];
  /** A request can override the default turn policy. */
  readonly turnPolicy?: TurnPolicy;
  readonly allowClientTools?: boolean;
  readonly trustedForwarders?: TrustedForwarders;
}

/** The channel that `eveChannel` returns. */
export type EveChannel = Channel;

const HEARTBEAT_MS = 15_000;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const notActive = (): Response =>
  json({ ok: false, code: "session_not_active", error: "The session is no longer active." }, 409);

const accepted = (sessionId: string, deliveryId?: string, status = 200): Response =>
  json({ ok: true, sessionId, ...(deliveryId !== undefined && { deliveryId }) }, status, { [EVE_SESSION_ID_HEADER]: sessionId });

const EVE_INTERACTIONS_ROUTE = `${EVE_SESSION_ROUTE_PATTERN}/interactions`;

const interactionErrors = {
  InteractionInvalid: [400, "invalid_response"],
  InteractionForbidden: [403, "forbidden"],
  InteractionStale: [409, "stale_interaction"],
  InteractionConflict: [409, "interaction_conflict"],
} as const;

function interactionError(error: unknown): Response | undefined {
  const failure = error instanceof WorkflowUpdateFailedError ? error.cause : error;
  if (!(failure instanceof Error) || !("type" in failure) || typeof failure.type !== "string" ||
      !Object.hasOwn(interactionErrors, failure.type)) return undefined;
  const [status, code] = interactionErrors[failure.type as keyof typeof interactionErrors];
  return json({ ok: false, code, error: failure.message }, status);
}

const isTurnPolicy = (value: unknown): value is TurnPolicy => value === "steer" || value === "queue";

function parseClientContext(value: unknown): ClientContextValue | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return parseJsonObject(value);
  if (!value.every((entry) => typeof entry === "string" && entry.length > 0)) throw new TypeError();
  return value.length ? value : undefined;
}

function contextEntries(value: ClientContextValue | undefined, fromClient: boolean): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const entries = typeof value === "string" ? [value] : Array.isArray(value) ? value : [JSON.stringify(value)];
  return fromClient ? entries.map((entry) => `Client context:\n${entry}`) : entries;
}

function isPart(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { type, text, mediaType } = value as Record<string, unknown>;
  return type === "text" ? typeof text === "string" : type === "file" && typeof mediaType === "string";
}

const isMessage = (value: unknown): value is MessageContent =>
  typeof value === "string" || (Array.isArray(value) && value.every(isPart));

const DEFAULT_BODY_BYTES = 2 * 1024 * 1024;

async function readBody(request: Request, limit?: number): Promise<Record<string, unknown> | Response> {
  const raw = await readBoundedRequestBytes(request, limit ?? DEFAULT_BODY_BYTES);
  if (raw === undefined) {
    return json({
      ok: false,
      code: limit !== undefined ? "invalid_response" : "payload_too_large",
      error: limit !== undefined ? "The client tool submission exceeds the size limit." : "The request body exceeds the size limit.",
    }, 413);
  }
  const text = raw.toString("utf8");
  if (text.trim() === "") return {};
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const { message } = body as Record<string, unknown>;
      if (message === undefined || isMessage(message)) return body as Record<string, unknown>;
      return json({ ok: false, error: "`message` must be text, or a list of text parts and of file parts with a `mediaType`." }, 400);
    }
  } catch {
  }
  return json({ ok: false, error: "The request body must be a JSON object." }, 400);
}

async function stream(sessionId: string, request: Request, childWorkflowId?: string): Promise<Response> {
  const url = new URL(request.url);
  const host = currentSessionHost();
  const workflowId = childWorkflowId ?? sessionOperations(host).workflowIdOf(sessionId);
  const reader = WorkflowStreamClient.create(host.client, workflowId);
  const requested = Number(url.searchParams.get("startIndex") ?? 0);
  const from = !Number.isSafeInteger(requested)
    ? 0
    : requested < 0
      ? Math.max(0, (await reader.getOffset()) + 1 + requested)
      : requested;
  // A turn's lines need the turn from its first item. `start` is the offset where the turn that holds line `from`
  // began, and `end` is the offset after the stream's last item, which is also the index of that item's line.
  const { start, turns, end } = await host.client.workflow
    .getHandle(workflowId)
    .query<ReadFrom, [number]>(READ_FROM_QUERY, Math.max(0, from - 1));
  const abandoned = new AbortController();
  const signal = AbortSignal.any([abandoned.signal, request.signal]);
  const items = readSessionStream(host.client, workflowId, [], start, signal);
  const lineOf = sessionLineTranslator(childWorkflowId === undefined ? workflowId : sessionId, turns, { modelEvents: true });
  const follow = url.searchParams.get("follow") !== "false";
  const encoder = new TextEncoder();
  let heartbeat: NodeJS.Timeout | undefined;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (value: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      let next = from;
      const moveTo = (index: number) => {
        if (index <= next) return;
        write({ $eve: "position", next: index });
        next = index;
      };
      try {
        if (from === 0) {
          write({ at: new Date().toISOString(), facts: [{ type: "session.started", data: {} }] });
          next = 1;
        }
        let sessionEnded = false;
        let reached = !follow && (end === 0 || from > end);
        if (!reached) {
          if (follow) {
            heartbeat = setInterval(() => {
              try {
                write({ $eve: "heartbeat" });
              } catch {
                clearInterval(heartbeat);
              }
            }, HEARTBEAT_MS);
          }
          for await (const item of items) {
            const line = lineOf(item);
            const index = item.offset + 1;
            if (line !== undefined && index >= from) {
              moveTo(index);
              write(line);
              sessionEnded ||= "facts" in line && line.facts.some((fact) => fact.type === "session.ended");
              next = index + 1;
            }
            if (index >= end) {
              moveTo(end + 1);
              if (!follow) {
                reached = true;
                break;
              }
            }
          }
        }
        if (!reached && !signal.aborted) {
          if (!sessionEnded) {
            write({ at: new Date().toISOString(), facts: [{ type: "session.ended", data: { outcome: "completed" } }] });
          }
          write({ $eve: "stream.ended" });
        }
      } catch {
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
        }
      }
    },
    async cancel() {
      clearInterval(heartbeat);
      abandoned.abort();
      await items.return(undefined);
    },
  });

  return new Response(body, {
    headers: {
      "content-type": EVE_MESSAGE_STREAM_CONTENT_TYPE,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      [EVE_SESSION_ID_HEADER]: sessionId,
      [EVE_STREAM_FORMAT_HEADER]: EVE_MESSAGE_STREAM_FORMAT,
      [EVE_STREAM_VERSION_HEADER]: EVE_MESSAGE_STREAM_VERSION,
      [EVE_STREAM_TAIL_INDEX_HEADER]: String(end),
    },
  });
}

type Route = (request: Request, args: SessionRouteArgs, caller: SessionAuthContext) => Promise<Response>;

async function canAccessEveSession(
  sessionId: string, caller: SessionAuthContext, delivery?: { forwarded?: SessionAuthContext },
): Promise<boolean> {
  const host = currentSessionHost();
  if (!isChannelSessionId(host, sessionId)) return false;
  const asserted = delivery?.forwarded;
  const members = await sessionOperations(host).forwardedMembers(sessionId);
  if (members === undefined) {
    const actor = asserted ?? caller;
    return isOwnSession(host, sessionId, actor) &&
      ((await host.canAccessSession?.(sessionId, actor)) ?? asserted === undefined);
  }
  const user = members.users.includes(forwardedMemberKey(asserted ?? caller));
  const transport = members.transport === forwardedMemberKey(caller);
  if (!user && (asserted !== undefined || (transport && delivery !== undefined))) return false;
  return (await host.canAccessSession?.(sessionId, caller)) ?? (user || transport);
}

/** Reject foreign channel session IDs as missing to avoid revealing another caller's conversation. */
const forSession =
  (route: (sessionId: string, ...rest: Parameters<Route>) => Promise<Response>): Route =>
  async (request, args, caller) => {
    const sessionId = args.params.sessionId as string;
    return await canAccessEveSession(sessionId, caller) ? route(sessionId, request, args, caller) : notActive();
  };

function serverError(error: unknown): Response {
  console.error("[teve] HTTP channel request failed", { type: error instanceof Error ? error.name : typeof error });
  return json({ ok: false, error: "Internal server error." }, 500);
}

async function runRoute(route: Route, request: Request, args: SessionRouteArgs, caller: SessionAuthContext): Promise<Response> {
  try {
    return await route(request, args, caller);
  } catch (error) {
    if (SessionNotActiveError.is(error) || error instanceof WorkflowNotFoundError) return notActive();
    if (HttpError.is(error)) return error.response;
    const handled = interactionError(error);
    return handled ?? serverError(error);
  }
}

const health = async () => json({ ok: true, status: "ready" });

/** Defines the authenticated session routes under /eve/v1. */
export function eveChannel(input: EveChannelConfig): EveChannel {
  if (input?.auth === undefined) throw new Error("eveChannel requires auth. Use none() for explicit public access.");
  return defineChannel({
    ...(input.turnPolicy !== undefined && { turnPolicy: input.turnPolicy }),
    routes: [
      { method: "GET", path: EVE_HEALTH_ROUTE_PATH, handler: health },
      { method: "HEAD", path: EVE_HEALTH_ROUTE_PATH, handler: health },
      ...sessionRoutes(input).map(({ method, path, route }): RouteDefinition => ({
        method, path,
        async handler(request, args) {
          const caller = await routeAuth(request, input.auth);
          if (caller instanceof Response) return caller;
          return runRoute(route, request, args, sessionAuthFromResult(caller));
        },
      })),
    ],
  });
}

function sessionRoutes(input: EveChannelConfig) {
  const declarations = (body: Record<string, unknown>, auth: SessionAuthContext | null) => {
    if (body.clientTools === undefined) return {};
    const host = currentSessionHost();
    if (host.claudeCode) return json({ ok: false, error: "Client tools require the native harness." }, 400);
    if (!identified(auth) || (!host.allowClientTools && input.allowClientTools !== true)) {
      return json({ ok: false, code: "forbidden", error: "Client tool declarations require an identified caller and an enabled agent or channel." }, 403);
    }
    if (body.message === undefined) {
      return json({ ok: false, code: "invalid_response", error: "Client tool declarations require a message." }, 400);
    }
    try {
      return { clientTools: clientToolDeclarations(body.clientTools), ...(input.allowClientTools === true && { clientToolsAllowedByChannel: true as const }) };
    } catch (error) {
      return json({ ok: false, code: "invalid_response", error: (error as Error).message }, 400);
    }
  };

  const deliveryTransport = (body: Record<string, unknown>, auth: SessionAuthContext | null) => {
    const host = currentSessionHost();
    if (body.clientTools !== undefined || host.protectedInteractions) return { interactionTransport: "http" as const };
    // These opted-in agents can introduce interactions during the turn. Let
    // them relay responses while keeping the acceptance-only HTTP reply.
    if (host.runtimeInteractions) return { interactionTransport: "http" as const, admissionOnly: false as const };
    return identified(auth) ? { capabilities: { requestInput: true } } : {};
  };

  const fulfill = (operation: "claim" | "result") => forSession(async (sessionId, request, args, auth) => {
    if (!identified(auth)) return json({ ok: false, code: "forbidden", error: "An identified requester is required." }, 403);
    const body = await readBody(request, operation === "claim" ? 1024 : CLIENT_TOOL_BYTES + 1024);
    if (body instanceof Response) return body;
    const { claim } = body;
    const resultKind = operation === "result" ? clientToolResultKind(body) : undefined;
    if (typeof claim !== "string" || !CLIENT_TOOL_CLAIM_HEX.test(claim) ||
        (operation === "claim" && Object.keys(body).length !== 1) ||
        (operation === "result" && (Object.keys(body).length !== 2 || resultKind === undefined))) {
      return json({ ok: false, code: "invalid_response", error: operation === "claim" ? "A valid client claim is required."
        : "Provide a valid claim and exactly one output or nonempty error." }, 400);
    }
    const hasOutput = resultKind === "output";
    const { agent, client } = currentSessionHost();
    const options = { agent, session: sessionId, interactionId: args.params.interactionId as string, auth, claim };
    let receipt;
    if (operation === "claim") {
      receipt = await claimTool(client, options);
    } else {
      let value;
      try {
        value = clientJson(hasOutput ? body.output : body.error, hasOutput ? "Client tool output" : "Client tool error", undefined, true).value;
      } catch (error) {
        return json({ ok: false, code: "invalid_response", error: (error as Error).message }, 400);
      }
      receipt = await submitToolResult(client, { ...options, ...(hasOutput ? { output: value } : { error: value as string }) });
    }
    return json({ ok: true, ...receipt });
  });

  const prepare = async (
    request: Request, body: Record<string, unknown>, forwarded: { current: SessionAuthContext; initiator?: SessionAuthContext }, sessionId?: string,
  ) => {
    const invalid = (error: string) => json({ ok: false, code: "invalid_request", error }, 400);
    if (body.clientContext !== undefined && body.ephemeralContext !== undefined) {
      return invalid("Use either clientContext or ephemeralContext.");
    }
    const legacy = body.ephemeralContext !== undefined;
    let clientContext: ClientContextValue | undefined;
    let ephemeralContext: readonly string[] | undefined;
    try {
      if (legacy) {
        const error = validateEphemeralContext(body.ephemeralContext);
        if (error) return invalid(error);
        ephemeralContext = clientContext = body.ephemeralContext as readonly string[];
      } else {
        clientContext = parseClientContext(body.clientContext);
        ephemeralContext = contextEntries(clientContext, true);
        if (ephemeralContext && validateEphemeralContext(ephemeralContext)) return invalid("clientContext exceeds the turn context limit.");
      }
    } catch {
      return invalid("clientContext must be a string, an array of non-empty strings or a JSON object.");
    }
    if (!legacy && body.clientContext !== undefined && body.message === undefined && !(Array.isArray(body.answers) && body.answers.length)) {
      return invalid("clientContext requires a message or answers.");
    }
    const requested = isTurnPolicy(body.turnPolicy) ? body.turnPolicy : undefined;
    let turnPolicy = requested ?? input.turnPolicy;
    let outputSchema: JsonObject | undefined;
    if (body.outputSchema !== undefined) {
      try {
        outputSchema = parseJsonObject(body.outputSchema);
        if (body.message === undefined || utf8Length(JSON.stringify(outputSchema)) > 16 * 1024) throw new TypeError();
      } catch {
        return invalid("outputSchema requires a message and must be a JSON object up to 16 KiB.");
      }
    }
    let auth: SessionAuthContext | null = forwarded.current;
    if (body.message !== undefined && input.onMessage) {
      try {
        const result = await input.onMessage({
          eve: { caller: forwarded.current, request, sessionId, clientContext, turnPolicy: requested },
        }, body.message as MessageContent);
        auth = result.auth === null ? null : sessionAuthFromResult(result.auth);
        if (result.clientContext !== undefined) {
          ephemeralContext = contextEntries(parseClientContext(result.clientContext), false);
          if (ephemeralContext && validateEphemeralContext(ephemeralContext)) throw new TypeError();
        }
        turnPolicy = result.turnPolicy ?? turnPolicy;
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        return json({ ok: false, error: "onMessage handler failed." }, 500);
      }
    }
    const clientTools = declarations(body, auth);
    if (clientTools instanceof Response) return clientTools;
    return { auth, initiatorAuth: forwarded.initiator, clientTools, ephemeralContext, turnPolicy, outputSchema };
  };

  const operationScope = (caller: SessionAuthContext, operationId: string) => {
    const { agent, channel, client } = currentSessionHost();
    return createHash("sha256").update(JSON.stringify([
      "teve:create-operation:v1", agent, channel, client.workflow.options.namespace, operationSessionToken(caller, operationId),
    ])).digest("hex");
  };

  const probeCreate: Route = async (request, _args, auth) => {
    const operationId = request.headers.get(TEVE_CREATE_OPERATION_ID);
    if (!identified(auth) || operationId === null || !/^teve_[a-f0-9]{64}$/.test(operationId)) return notActive();
    return new Response(null, {
      status: 204,
      headers: { "cache-control": "no-store", [TEVE_CREATE_OPERATION_SCOPE]: operationScope(auth, operationId) },
    });
  };

  const create = (durable: boolean): Route => async (request, args, auth) => {
    const body = await readBody(request);
    if (body instanceof Response) return body;
    if (body.clientContext !== undefined && body.message === undefined) {
      return json({ ok: false, code: "invalid_request", error: "clientContext requires a message when creating a session." }, 400);
    }
    const forwarded = await forwardedPrincipal(body.forwardedPrincipal, auth, input.trustedForwarders);
    if (forwarded instanceof Response) return forwarded;
    let continuationToken: string | undefined;
    if (durable || body.operationId !== undefined) {
      if (typeof body.operationId !== "string" || !body.operationId) {
        return json({ ok: false, error: "Expected 'operationId' to be a non-empty string." }, 400);
      }
      if (!identified(auth) || !identified(forwarded.current)) {
        return json({ ok: false, error: "operationId requires an authenticated principal." }, 400);
      }
      if (durable && (!/^teve_[a-f0-9]{64}$/.test(body.operationId) ||
          request.headers.get(TEVE_CREATE_OPERATION_SCOPE) !== operationScope(auth, body.operationId))) {
        return json({ ok: false, error: "The verified caller does not match this remote operation." }, 409);
      }
      const asserted = forwarded.initiator === undefined ? undefined : [forwarded.current, forwarded.initiator];
      continuationToken = operationSessionToken(auth, body.operationId, asserted, durable);
      const existing = await sessionOperations(currentSessionHost()).resolveOperationSession(continuationToken, durable);
      if (existing !== undefined) return accepted(existing.id, operationDeliveryId(existing.id), 202);
    }
    const prepared = await prepare(request, body, forwarded);
    if (prepared instanceof Response) return prepared;
    const { clientTools, ephemeralContext, turnPolicy, outputSchema } = prepared;
    const createSession = readRouteSessionCreator(args);
    if (createSession === undefined) throw new Error("This route works only inside teve's channel handler.");
    const created = await createSession({
      auth: prepared.auth,
      ...(prepared.initiatorAuth !== undefined && { initiatorAuth: prepared.initiatorAuth }),
      ...(forwarded.initiator !== undefined && {
        forwarding: { transport: auth, principal: { current: forwarded.current, initiator: forwarded.initiator } },
      }),
      ...(continuationToken !== undefined && { continuationToken }),
      ...(durable && { durableOperation: true as const }),
      ...(body.message !== undefined && {
        ...deliveryTransport(body, prepared.auth),
        input: {
          message: body.message as MessageContent,
          ...clientTools,
          ...(outputSchema !== undefined && { outputSchema }),
          ...(ephemeralContext !== undefined && { ephemeralContext }),
          ...(turnPolicy !== undefined && { turnPolicy }),
        },
      }),
    });
    return accepted(created.sessionId, created.deliveryId, continuationToken === undefined ? 200 : 202);
  };

  const send: Route = async (request, args, auth) => {
    const sessionId = args.params.sessionId as string;
    if (!isChannelSessionId(currentSessionHost(), sessionId)) return notActive();
    const body = await readBody(request);
    if (body instanceof Response) return body;
    const forwarded = await forwardedPrincipal(body.forwardedPrincipal, auth, input.trustedForwarders);
    if (forwarded instanceof Response) return forwarded;
    const hasAnswers = Array.isArray(body.answers) ? body.answers.length > 0 : body.answers != null;
    const delivers = body.message !== undefined || hasAnswers || forwarded.initiator !== undefined;
    if (!await canAccessEveSession(sessionId, auth, delivers ? {
      ...(forwarded.initiator !== undefined && { forwarded: forwarded.current }),
    } : undefined)) return notActive();
    const prepared = await prepare(request, body, forwarded, sessionId);
    if (prepared instanceof Response) return prepared;
    const { clientTools, ephemeralContext, turnPolicy, outputSchema } = prepared;
    const session = args.attachSession(sessionId);
    if (body.message !== undefined) {
      const sent = await session.send(body.message as MessageContent, {
        ...clientTools,
        ...(outputSchema !== undefined && { outputSchema }),
        auth: prepared.auth,
        ...deliveryTransport(body, prepared.auth),
        ...(ephemeralContext !== undefined && { ephemeralContext }),
        ...(typeof body.idempotencyKey === "string" && { idempotencyKey: body.idempotencyKey }),
        ...(turnPolicy !== undefined && { turnPolicy }),
      });
      return accepted(sessionId, sent.deliveryId);
    }
    const answers: Answer[] = [];
    if (body.answers != null) {
      if (!Array.isArray(body.answers)) {
        return json({ ok: false, code: "invalid_response", error: "Send an array of answers." }, 400);
      }
      const approvals = body.answers.some((answer) => typeof answer?.interactionId === "string" && usesRespondUpdate(answer.interactionId));
      if (approvals && body.answers.length > 16) {
        return json({ ok: false, code: "invalid_response", error: "Send at most 16 approval answers." }, 400);
      }
      for (const answer of approvals ? body.answers : body.answers.slice(0, 1)) {
        if (answer === null || typeof answer !== "object" || typeof answer.interactionId !== "string" ||
            !answer.interactionId || (approvals && answer.interactionId.length > 128) ||
            (answer.optionId !== undefined && (typeof answer.optionId !== "string" || approvals && answer.optionId.length > 128)) ||
            (answer.text !== undefined && typeof answer.text !== "string")) {
          return json({ ok: false, code: "invalid_response", error: "Each answer needs an interaction ID and a valid option or text." }, 400);
        }
        const { interactionId, optionId, text } = answer;
        answers.push({ interactionId, optionId, text });
      }
    }
    if (answers.length > 0) {
      const idempotencyKey = answers.some(({ interactionId }) => usesRespondUpdate(interactionId))
        ? request.headers.get("Idempotency-Key") ?? body.idempotencyKey : undefined;
      if (idempotencyKey !== undefined &&
          (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 128)) {
        return json({ ok: false, code: "invalid_response", error: "The idempotency key must contain 1 to 128 characters." }, 400);
      }
      const receipt = await session.respond(answers, { auth: forwarded.current, interactionTransport: "http", idempotencyKey, ephemeralContext });
      return accepted(sessionId, receipt.deliveryId);
    }
    return json({ ok: true, sessionId, status: (await session.active()) ? "ready" : "no_active_session" });
  };

  const end = forSession(async (sessionId, _request, args) => {
    await args.attachSession(sessionId).end();
    return json({ ok: true, sessionId });
  });

  const cancel = forSession(async (sessionId, request, args, auth) => {
    const body = await readBody(request);
    if (body instanceof Response) return body;
    // eve's client sends the turn that it saw, so that a late cancel stops no newer turn, and `null` when it saw none.
    const turnId = typeof body.turnId === "string" || body.turnId === null ? body.turnId : undefined;
    const receipt = await args.attachSession(sessionId).cancel({ auth, ...(turnId !== undefined && { turnId }) });
    return accepted(sessionId, receipt.deliveryId);
  });

  const withdraw = forSession(async (sessionId, request, _args, auth) => {
    const body = await readBody(request);
    if (body instanceof Response) return body;
    const { deliveryId } = body;
    if (typeof deliveryId !== "string" || !deliveryId || deliveryId.length > 128) {
      return json({ ok: false, code: "invalid_request", error: "Name the message with its deliveryId." }, 400);
    }
    const { agent, client } = currentSessionHost();
    const { status } = await withdrawMessage(client, { agent, session: sessionId, deliveryId, auth });
    return json({ ok: true, sessionId, deliveryId, status });
  });

  const compact = forSession(async (sessionId, request, args, auth) => {
    const body = await readBody(request);
    if (body instanceof Response) return body;
    const receipt = await args.attachSession(sessionId).compact({ auth });
    return accepted(sessionId, receipt.deliveryId);
  });

  const clear = forSession(async (sessionId, request, args, auth) => {
    const body = await readBody(request);
    if (body instanceof Response) return body;
    const host = currentSessionHost();
    // A channel that accepts per-message tools can have a protected turn even
    // when no client tools were declared in the agent's files.
    const options = host.protectedInteractions ? { auth, interactionTransport: "http" as const }
      : host.runtimeInteractions || host.allowClientTools || input.allowClientTools ? { auth } : undefined;
    const receipt = await args.attachSession(sessionId).clear(options);
    return accepted(sessionId, receipt.deliveryId);
  });

  const streamChild = async (parent: string, callId: string, childId: string, request: Request, caller: SessionAuthContext) => {
    const host = currentSessionHost();
    const parentWorkflowId = sessionOperations(host).workflowIdOf(parent);
    const child = await boundTask(host.client, parentWorkflowId, {
      callId, childId, owner: taskOwner(caller),
    }).catch(() => undefined);
    if (child === undefined) return notActive();
    const response = await stream(childId, request, child.binding.workflowId);
    response.headers.set(EVE_OBSERVATION_KEY_HEADER, localObservationKey(childId));
    return response;
  };

  const directChild: Route = async (request, { params }, caller) => {
    const { parentSessionId, callId, childSessionId } = params;
    if (parentSessionId === undefined || !await canAccessEveSession(parentSessionId, caller) ||
        callId === undefined || childSessionId === undefined) return notActive();
    return await streamChild(parentSessionId, callId, childSessionId, request, caller);
  };

  const descendant = forSession(async (parent, request, _args, caller) => {
    const url = new URL(request.url);
    const raw = url.searchParams.get("children");
    let path: unknown;
    try {
      if (raw === null || raw.length > 4096) throw new Error();
      path = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: "Invalid descendant path." }, 400);
    }
    const hop: Partial<DescendantHop> | undefined = Array.isArray(path) && path.length === 1 ? path[0] : undefined;
    if (!hop || typeof hop.sessionId !== "string" || hop.sessionId.length === 0 || hop.sessionId.length > 256 ||
        typeof hop.position !== "number" || !Number.isSafeInteger(hop.position) || hop.position < 1) {
      return json({ ok: false, error: "The descendant path must name one local child and its opening position." }, 400);
    }
    // The wire line number is the Temporal stream offset plus one.
    const offset = hop.position - 1;
    const host = currentSessionHost();
    const workflowId = sessionOperations(host).workflowIdOf(parent);
    const page = await host.client.workflow.getHandle(workflowId)
      .query<EventsPage, [number, number]>(EVENTS_QUERY, offset, offset + 1).catch(() => undefined);
    const entry = page?.events.find(([at]) => at === offset)?.[1];
    if (entry?.type !== "child.opened" || entry.sessionId !== hop.sessionId) return notActive();
    return await streamChild(parent, entry.owner.callId, hop.sessionId, request, caller);
  });

  const endpoint = (method: "GET" | "POST", path: string, route: Route) => ({ method, path, route });
  return [
    endpoint("GET", TEVE_CREATE_OPERATION_PATH, probeCreate),
    endpoint("POST", TEVE_CREATE_OPERATION_PATH, create(true)),
    endpoint("POST", EVE_SESSION_ROUTE_PATH, create(false)),
    endpoint("POST", EVE_SESSION_ROUTE_PATTERN, send),
    endpoint("GET", EVE_INTERACTIONS_ROUTE, forSession(async (sessionId, _request, _args, auth) => {
      const { client, agent } = currentSessionHost();
      return json({ ok: true, sessionId, interactions: await pendingInteractions(client, { agent, session: sessionId }, auth) });
    })),
    endpoint("POST", `${EVE_INTERACTIONS_ROUTE}/:interactionId/claim`, fulfill("claim")),
    endpoint("POST", `${EVE_INTERACTIONS_ROUTE}/:interactionId/result`, fulfill("result")),
    endpoint("GET", EVE_SESSION_STREAM_ROUTE_PATTERN, forSession((id, request) => stream(id, request))),
    endpoint("GET", EVE_SUBAGENT_STREAM_ROUTE_PATTERN, directChild),
    endpoint("GET", EVE_DESCENDANT_STREAM_ROUTE_PATTERN, descendant),
    endpoint("POST", EVE_SESSION_END_ROUTE_PATTERN, end),
    endpoint("POST", EVE_SESSION_RESET_ROUTE_PATTERN, end),
    endpoint("POST", EVE_SESSION_CANCEL_ROUTE_PATTERN, cancel),
    endpoint("POST", `${EVE_SESSION_ROUTE_PATTERN}/withdraw`, withdraw),
    endpoint("POST", EVE_SESSION_CLEAR_ROUTE_PATTERN, clear),
    endpoint("POST", EVE_SESSION_COMPACT_ROUTE_PATTERN, compact),
  ];
}

export interface SessionAccess {
  readonly sessionId: string;
  readonly caller: SessionAuthContext;
  readonly request: Request;
  readonly forwardedPrincipal?: ForwardedSessionPrincipal;
}

export interface TeveRouteOptions extends EveChannelConfig {
  readonly agent: string;
  readonly client: Client | (() => Client | Promise<Client>);
  readonly taskQueue?: string;
  readonly basePath?: string;
  readonly sessions: {
    create(access: SessionAccess): void | Promise<void>;
    canAccess(access: SessionAccess): boolean | Promise<boolean>;
  };
}

export function createTeveRouteHandlers(options: TeveRouteOptions) {
  if (!options.auth || typeof options.sessions?.create !== "function" || typeof options.sessions.canAccess !== "function") {
    throw new Error("Provide auth, sessions.create and sessions.canAccess to protect the agent's conversations.");
  }
  const { agent, client, taskQueue = DEFAULT_TASK_QUEUE } = options;
  if (!agent?.trim() || !taskQueue.trim()) throw new Error("Provide an agent name and a nonempty task queue.");
  const prefix = (options.basePath ?? "").replace(/\/$/, "");
  if (prefix && !/^(\/[\w-]+)+$/.test(prefix)) throw new Error("Use a basePath like /api/chat.");
  const routes = sessionRoutes(options);
  const handle = async (request: Request): Promise<Response> => {
    const { pathname, origin } = new URL(request.url);
    if (pathname === prefix + EVE_HEALTH_ROUTE_PATH && (request.method === "GET" || request.method === "HEAD")) {
      return request.method === "HEAD" ? new Response(null, { headers: { "cache-control": "no-store" } }) : health();
    }
    for (const { method, path, route } of routes) {
      if (method !== request.method) continue;
      const params = matchPath(prefix + path, pathname);
      if (!params) continue;
      const source = request.headers.get("origin");
      if (method === "POST" && source !== null && source !== origin) {
        return json({ ok: false, error: "Cross-origin request denied." }, 403);
      }
      try {
        const identity = await routeAuth(request, options.auth);
        if (identity instanceof Response) return identity;
        const caller = sessionAuthFromResult(identity);
        if (!identified(caller)) return json({ ok: false, error: "Sign in to use this agent." }, 401);
        const sessionId = params.sessionId ?? params.parentSessionId;
        const allows = async (id: string, requester: SessionAuthContext) =>
          await options.sessions.canAccess({ request, caller: requester, sessionId: id }) === true;
        if (sessionId !== undefined && (!isChannelSessionId({ channel: "eve" }, sessionId) || !await allows(sessionId, caller))) {
          return notActive();
        }
        const host: SessionHost = {
          client: typeof client === "function" ? await client() : client,
          agent, channel: "eve", taskQueue, protectedInteractions: true,
          beforeSessionStart: async (id, forwardedPrincipal) => options.sessions.create({
            request, caller, sessionId: id, ...(forwardedPrincipal !== undefined && { forwardedPrincipal }),
          }),
          canAccessSession: async (id, requester) => (id === sessionId && requester === caller) || await allows(id, requester),
          canReuseSession: async (id) => await allows(id, caller),
        };
        const sessions = sessionOperations(host);
        const args = attachRouteSessionCreator({ params, attachSession: sessions.attachSession }, sessions.createSession);
        const response = await withSessionHost(host, () => runRoute(route, request, args, caller));
        return scoped(host, response);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        return serverError(error);
      }
    }
    return json({ ok: false, error: "Not found." }, 404);
  };
  return { GET: handle, HEAD: handle, POST: handle };
}
