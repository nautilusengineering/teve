// Worker-side execution engine for agent/hooks/*.ts (Node/activity only, never imported by workflow.ts).
import type { JSONValue } from "ai";
import type { DynamicChannel } from "../define.js";
import { assertJsonBudget, digest, plainJson } from "../dynamic-step.js";
import { canonicalJson, utf8Length } from "../shared.js";
import {
  EVENTS_TOPIC,
  MODEL_TOPIC,
  type PublishedEvent as TeveEvent,
  turnIdOf,
} from "../types.js";
import { type StreamItem, textOf } from "../channels/deliver.js";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import { taskFact } from "../channels/task-facts.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import { authoringEventTypes } from "../vendor/eve/protocol/session-events/authoring.js";
import type {
  Cause,
  CommitLine,
  ErrorInfo,
  FactPosition,
  Principal,
  StoredLine,
  Usage,
  UserPart,
} from "../vendor/eve/protocol/session-events/envelope.js";
import type { DeliverySource } from "../vendor/eve/protocol/session-events/families/delivery.js";
import type { TurnSettledData } from "../vendor/eve/protocol/session-events/families/turn.js";
import {
  emptyPreviews,
  emptySessionView,
  foldLine,
} from "../vendor/eve/protocol/session-projection/fold.js";
import { snapshotOf } from "../vendor/eve/protocol/session-projection/session-view.js";
import type {
  SessionPreviews,
  SessionView as Tables,
} from "../vendor/eve/protocol/session-projection/tables.js";
import {
  assertHookForm,
  HOOK_CONTINUE_KEYS,
  type HookBaseContext,
  type HookContext,
  type HookContinueOptions,
  type HookContinueResult,
  type HookDefinition,
  type HookEventKey,
} from "../vendor/eve/public/definitions/hook.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import type { RuntimeSandboxSession } from "../vendor/eve/shared/sandbox-session.js";
import type { DynamicTurn, Memo } from "./shims/dynamic.js";
import type {
  HookActionSignal,
  HookClearInput,
  HookClearResult,
  HookContinuation,
  HookCursor,
  HookEndInput,
  HookEndRequest,
  HookMessageMeta,
  HookOpeningInput,
  HookOpeningResult,
  HookTurnInput,
  HookTurnResult,
} from "./types.js";

const VALID_EVENT_KEYS: ReadonlySet<string> = new Set<string>(["*", ...authoringEventTypes]);

/** Validated hook module loaded from `agent/hooks/`. */
export interface LoadedHook {
  readonly slug: string;
  readonly logicalPath: string;
  readonly definition: HookDefinition;
}

export function readHook(logicalPath: string, slug: string, value: unknown): LoadedHook {
  assertHookForm(value, logicalPath);
  const { events } = value as { events: Record<string, unknown> };
  for (const [key, handler] of Object.entries(events)) {
    if (!VALID_EVENT_KEYS.has(key)) {
      throw new Error(`${logicalPath} has unknown hook event "${key}".`);
    }
    if (handler !== undefined && typeof handler !== "function") {
      throw new Error(`${logicalPath} event handler "${key}" must be a function.`);
    }
  }
  return { slug, logicalPath, definition: value as HookDefinition };
}

const HOOK_TABLES_MAX_BYTES = 48 * 1024;
const HOOK_MEMOS_MAX_BYTES = 32 * 1024;
const MEMO_KEY_MAX_BYTES = 8 * 1024;
const MEMO_VALUE_MAX_BYTES = 16 * 1024;

export type HookLine = StoredLine<EveEvent, EveEvent>;

export interface HookCheckpoint {
  readonly cursor: HookCursor;
  readonly cancelledByHook?: string;
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly continuations: readonly HookContinuation[];
  readonly error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}

interface ModelStreamPart {
  type: string;
  id?: string;
  delta?: string;
  modelId?: string;
  finishReason?: { unified?: string } | string;
  usage?: {
    inputTokens?: { total?: number; noCache?: number; cacheRead?: number; cacheWrite?: number };
    outputTokens?: { total?: number; text?: number; reasoning?: number };
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function principalOfAuth(auth: SessionAuthContext | null | undefined): Principal | undefined {
  if (auth == null) return undefined;
  return {
    id: auth.principalId,
    type: auth.principalType,
    ...(auth.issuer !== undefined && { issuer: auth.issuer }),
  };
}

function principalKey(auth: SessionAuthContext | null | undefined, fallback: SessionAuthContext | null): string {
  const effective = auth === undefined ? fallback : auth;
  if (effective === null) return "none";
  return JSON.stringify([
    effective.principalType,
    effective.authenticator,
    effective.issuer ?? null,
    effective.principalId,
  ]);
}

function sourceNameOfChannel(channel: DynamicChannel | null): string {
  if (channel === null) return "direct";
  if (channel.name !== null) return channel.name;
  return channel.kind;
}

/** Restore eve's null-prototype dictionaries after JSON round-tripping through Temporal. */
export function restoreTables(saved: unknown): Tables {
  const tables = emptySessionView() as unknown as Record<string, unknown>;
  if (typeof saved !== "object" || saved === null) return tables as unknown as Tables;
  for (const [name, value] of Object.entries(saved as Record<string, unknown>)) {
    if (name === "usage" && typeof value === "object" && value !== null) {
      const savedUsage = value as { total?: Usage; byKind?: Record<string, Usage> };
      const byKind = Object.assign(Object.create(null) as Record<string, Usage>, savedUsage.byKind ?? {});
      tables.usage = {
        total: savedUsage.total ?? (tables.usage as Tables["usage"]).total,
        byKind,
      };
      continue;
    }
    const empty = tables[name];
    tables[name] =
      typeof empty === "object" && empty !== null && Object.getPrototypeOf(empty) === null
        ? Object.assign(Object.create(null) as object, value)
        : value;
  }
  return tables as unknown as Tables;
}

export function restorePreviews(saved: unknown): SessionPreviews {
  const previews = emptyPreviews();
  if (typeof saved !== "object" || saved === null) return previews;
  const raw = saved as { calls?: Record<string, unknown>; parts?: Record<string, unknown> };
  if (raw.calls && typeof raw.calls === "object") {
    Object.assign(previews.calls, raw.calls);
  }
  if (raw.parts && typeof raw.parts === "object") {
    Object.assign(previews.parts, raw.parts);
  }
  return previews;
}

function plainTables(tables: Tables): Record<string, unknown> {
  return JSON.parse(JSON.stringify(tables)) as Record<string, unknown>;
}

/** Bound hook tables and memos so Temporal activity results and Continue-As-New stay well within payload limits. */
export function compactCursor(cursor: HookCursor): HookCursor {
  let tables = cursor.tables;
  if (tables !== undefined && utf8Length(JSON.stringify(tables)) > HOOK_TABLES_MAX_BYTES) {
    const copy = JSON.parse(JSON.stringify(tables)) as Record<string, unknown>;
    const calls = copy.calls as Record<string, Record<string, unknown>> | undefined;
    if (calls) {
      for (const row of Object.values(calls)) {
        if (row.status === "settled") {
          delete row.output;
          delete row.input;
        }
      }
    }
    const parts = copy.parts as Record<string, Record<string, unknown>> | undefined;
    if (parts) {
      for (const row of Object.values(parts)) {
        if (typeof row.value === "string" && row.value.length > 512) {
          row.value = `${row.value.slice(0, 512)}…`;
        } else if (typeof row.value === "object" && row.value !== null) {
          delete row.value;
        }
      }
    }
    tables = utf8Length(JSON.stringify(copy)) <= HOOK_TABLES_MAX_BYTES
      ? copy
      : {
          position: copy.position,
          session: copy.session,
          usage: copy.usage,
          calls: {},
          changes: {},
          children: {},
          deliveries: {},
          interactions: {},
          parts: {},
          responses: {},
          runs: {},
          tasks: {},
          turns: {},
        };
  }
  let memos = cursor.memos;
  if (memos !== undefined && utf8Length(JSON.stringify(memos)) > HOOK_MEMOS_MAX_BYTES) {
    const trimmed: Record<string, Record<string, JSONValue>> = {};
    for (const [scope, entries] of Object.entries(memos).reverse()) {
      const candidate = { ...trimmed, [scope]: entries };
      if (utf8Length(JSON.stringify(candidate)) > HOOK_MEMOS_MAX_BYTES) break;
      trimmed[scope] = entries;
    }
    memos = Object.keys(trimmed).length > 0 ? trimmed : undefined;
  }
  return {
    offset: cursor.offset,
    line: cursor.line,
    turns: cursor.turns,
    ...(cursor.sessionStarted && { sessionStarted: true as const }),
    ...(cursor.cleared && { cleared: true as const }),
    ...(cursor.hasClear && { hasClear: true as const }),
    ...(cursor.hasSessionEnd && { hasSessionEnd: true as const }),
    ...(tables !== undefined && { tables }),
    ...(cursor.previews !== undefined && { previews: cursor.previews }),
    ...(memos !== undefined && { memos }),
  };
}

function modelUsageOf(part: ModelStreamPart["usage"]): Usage | undefined {
  if (part === undefined) return undefined;
  const inputTokens = part.inputTokens?.total ?? 0;
  const outputTokens = part.outputTokens?.total ?? 0;
  const cacheReadTokens = part.inputTokens?.cacheRead ?? 0;
  const cacheWriteTokens = part.inputTokens?.cacheWrite ?? 0;
  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) {
    return undefined;
  }
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
}

function settleQuestion(tables: Tables, scope: { turnId: string }, callId: string, output: unknown, failed?: string): EveEvent[] {
  const row = tables.interactions[callId];
  if (row === undefined || row.status !== "open") return [];
  const answer = (output as { status?: string; answer?: string } | null)?.status === "answered"
    ? (output as { answer: string }).answer
    : undefined;
  const option = row.request.options?.find((candidate) => candidate.id === answer || candidate.label === answer);
  return [
    {
      type: "interaction.settled",
      scope,
      data:
        answer !== undefined
          ? { interactionId: callId, outcome: "accepted", response: option ? { optionId: option.id } : { text: answer } }
          : failed !== undefined
            ? { interactionId: callId, outcome: "failed", reason: failed }
            : { interactionId: callId, outcome: "withdrawn", reason: "superseded-by-message" },
    },
  ];
}

export interface HookTranslatorOptions {
  readonly agent: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly turns: number;
  readonly model: string;
  readonly channel: DynamicChannel | null;
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly parent?: { readonly sessionId: string; readonly callId: string };
  readonly tables: Tables;
  readonly sessionStarted: boolean;
  readonly cleared: boolean;
  readonly openingHandled?: boolean;
  readonly messageAuth?: Readonly<Record<string, SessionAuthContext | null>>;
  readonly messageHooks?: Readonly<Record<string, readonly string[]>>;
  readonly getCancelledByHook?: () => string | undefined;
}

/**
 * Translates raw Temporal stream items (`EVENTS_TOPIC` + `MODEL_TOPIC`) into eve `StoredLine`s
 * covering session start, deliveries, turns, model runs, usage, content deltas/completions,
 * tool calls, interactions, tasks, and clears.
 */
export function createHookLineTranslator(options: HookTranslatorOptions) {
  const { tables, turnId } = options;
  const channelSource = sourceNameOfChannel(options.channel);
  const scope = { turnId };
  let sessionStarted = options.sessionStarted;
  let cleared = options.cleared;
  let turnOpen = options.openingHandled === true;
  let turns = options.turns;
  const openDeliveries: string[] = [];
  if (turnOpen) {
    for (const [id, row] of Object.entries(tables.deliveries)) {
      if (row.status !== "settled" && row.turnId === turnId) openDeliveries.push(id);
    }
  }
  const answeredByMessage = new Set<string>();
  const clearing = new Set<string>();
  const startedTasks = new Map<string, string>();
  let step = 0;
  let runOpen = false;
  let currentModelId = options.model;
  let textParts = new Map<string, { partId: string; text: string }>();
  let reasoningParts = new Map<string, { partId: string; text: string }>();
  const modelDecoder = new TextDecoder();

  const runId = () => `${turnId}:run_${step}`;
  const commit = (atMs: number | undefined, ...facts: EveEvent[]): CommitLine<EveEvent> => ({
    at: new Date(atMs ?? Date.now()).toISOString(),
    facts,
  });

  const settleOpenDeliveries = (outcome: "handled" | "awaiting-input" | "failed"): EveEvent[] =>
    openDeliveries.splice(0).map((deliveryId): EveEvent => ({
      type: "delivery.settled",
      data: { deliveryId, outcome, turnId },
    }));

  const sessionStartLine = (atMs: number): HookLine | undefined => {
    if (sessionStarted) return undefined;
    sessionStarted = true;
    return commit(atMs, {
      type: "session.started",
      data: {
        runtime: { agentId: options.agent, eveVersion: "teve" },
        ...(options.parent !== undefined && {
          parent: { sessionId: options.parent.sessionId, callId: options.parent.callId },
        }),
      },
    });
  };

  const openingLinesForMessages = (messages: readonly HookMessageMeta[], atMs: number): HookLine[] => {
    const out: HookLine[] = [];
    const started = sessionStartLine(atMs);
    if (started !== undefined) out.push(started);

    for (const message of messages) {
      const hookSlugs = message.hookSlugs && message.hookSlugs.length > 0 ? message.hookSlugs : undefined;
      if (hookSlugs !== undefined) {
        const facts: EveEvent[] = [];
        const principal = principalOfAuth(message.auth);
        for (const [index, slug] of hookSlugs.entries()) {
          const deliveryId = index === 0 ? message.id : `${message.id}:${slug}`;
          const source: DeliverySource = { channel: channelSource, hook: slug };
          facts.push({
            type: "delivery.admitted",
            data: { deliveryId, source, ...(principal !== undefined && { principal }) },
          });
          if (!turnOpen) {
            const follows = turns > 0 && !cleared ? turnIdOf(turns - 1) : null;
            cleared = false;
            turnOpen = true;
            facts.push({
              type: "turn.started",
              scope,
              data: { turnId, cause: { deliveryId }, follows },
            });
          }
          facts.push({
            type: "delivery.consumed",
            scope,
            data: { deliveryId, turnId, parts: [{ kind: "text", text: message.text }] },
          });
          openDeliveries.push(deliveryId);
        }
        if (facts.length > 0) out.push(commit(atMs, ...facts));
        continue;
      }

      const deliveryId = message.id;
      const principal = principalOfAuth(message.auth === undefined ? options.auth.current : message.auth);
      const source: DeliverySource = { channel: channelSource };
      const facts: EveEvent[] = [
        { type: "delivery.admitted", data: { deliveryId, source, ...(principal !== undefined && { principal }) } },
      ];
      if (!turnOpen) {
        const follows = turns > 0 && !cleared ? turnIdOf(turns - 1) : null;
        cleared = false;
        turnOpen = true;
        facts.push({
          type: "turn.started",
          scope,
          data: { turnId, cause: { deliveryId }, follows },
        });
      }
      facts.push({
        type: "delivery.consumed",
        scope,
        data: { deliveryId, turnId, parts: [{ kind: "text", text: message.text }] },
      });
      openDeliveries.push(deliveryId);
      out.push(commit(atMs, ...facts));
    }
    return out;
  };

  const ensureRunFacts = (): EveEvent[] => {
    if (runOpen) return [];
    runOpen = true;
    const id = runId();
    const runScope = { turnId, runId: id };
    return [
      { type: "model.requested", scope: runScope, data: { runId: id, owner: { turnId } } },
      { type: "model.started", scope: runScope, data: { runId: id, modelId: currentModelId, attempt: 0 } },
    ];
  };

  const translateItem = (item: StreamItem): { lines: HookLine[]; ended: boolean } => {
    if (item.topic === MODEL_TOPIC) {
      if (!turnOpen) return { lines: [], ended: false };
      const part = JSON.parse(modelDecoder.decode(item.data as Uint8Array)) as ModelStreamPart;
      if (part.type === "response-metadata" && typeof part.modelId === "string" && part.modelId !== "") {
        currentModelId = part.modelId;
        return { lines: [], ended: false };
      }
      if (part.type === "text-delta" && part.id !== undefined && part.delta) {
        const out: HookLine[] = [];
        const intro = ensureRunFacts();
        if (intro.length > 0) out.push(commit(undefined, ...intro));
        const id = runId();
        const known = textParts.get(part.id);
        const entry = known ?? { partId: `${turnId}:${step}:${part.id}`, text: "" };
        entry.text += part.delta;
        textParts.set(part.id, entry);
        out.push({
          progress: {
            type: "content.delta",
            scope: { turnId, runId: id },
            data: { partId: entry.partId, delta: part.delta, ...(known === undefined && { kind: "text" as const }) },
          },
        });
        return { lines: out, ended: false };
      }
      if (part.type === "reasoning-delta" && part.id !== undefined && part.delta) {
        const out: HookLine[] = [];
        const intro = ensureRunFacts();
        if (intro.length > 0) out.push(commit(undefined, ...intro));
        const id = runId();
        const known = reasoningParts.get(part.id);
        const entry = known ?? { partId: `${turnId}:${step}:r:${part.id}`, text: "" };
        entry.text += part.delta;
        reasoningParts.set(part.id, entry);
        out.push({
          progress: {
            type: "content.delta",
            scope: { turnId, runId: id },
            data: { partId: entry.partId, delta: part.delta, ...(known === undefined && { kind: "reasoning" as const }) },
          },
        });
        return { lines: out, ended: false };
      }
      if (part.type === "finish") {
        const id = runId();
        const runScope = { turnId, runId: id };
        const facts: EveEvent[] = [...ensureRunFacts()];
        for (const entry of reasoningParts.values()) {
          if (entry.text !== "") {
            facts.push({
              type: "content.completed",
              scope: runScope,
              data: { partId: entry.partId, runId: id, kind: "reasoning", value: entry.text, phase: "narration" },
            });
          }
        }
        const reason = typeof part.finishReason === "string" ? part.finishReason : part.finishReason?.unified ?? "stop";
        if (reason === "tool-calls") {
          for (const entry of textParts.values()) {
            if (entry.text !== "") {
              facts.push({
                type: "content.completed",
                scope: runScope,
                data: { partId: entry.partId, runId: id, kind: "text", value: entry.text, phase: "narration" },
              });
            }
          }
          textParts = new Map();
        }
        facts.push({
          type: "model.settled",
          scope: runScope,
          data: { runId: id, outcome: "completed", finishReason: reason },
        });
        const usage = modelUsageOf(part.usage);
        if (usage !== undefined) {
          facts.push({
            type: "usage.recorded",
            scope: runScope,
            data: { owner: { runId: id }, kind: "model", usage },
          });
        }
        reasoningParts = new Map();
        runOpen = false;
        step += 1;
        return { lines: [commit(undefined, ...facts)], ended: false };
      }
      return { lines: [], ended: false };
    }

    if (item.topic !== EVENTS_TOPIC) return { lines: [], ended: false };
    const event = item.data as TeveEvent;
    const atMs = event.at;

    if (event.type === "cancel.ignored") {
      return {
        lines: [
          commit(
            atMs,
            { type: "delivery.admitted", data: { deliveryId: event.id, source: { control: "cancel" } } },
            { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored" } },
          ),
        ],
        ended: false,
      };
    }

    if (event.type === "message.user") {
      const deliveryId = event.id ?? `message_${item.offset}`;
      if (event.answers !== undefined) answeredByMessage.add(event.answers);
      const auth =
        options.messageAuth !== undefined && Object.hasOwn(options.messageAuth, deliveryId)
          ? options.messageAuth[deliveryId]
          : options.auth.current;
      const hookSlugs = options.messageHooks?.[deliveryId];
      const lines = openingLinesForMessages(
        [{ id: deliveryId, text: event.text, auth, ...(hookSlugs !== undefined && { hookSlugs }) }],
        atMs ?? Date.now(),
      );
      return { lines, ended: false };
    }

    if ((event.type === "context.started" || event.type === "context.settled") && event.kind === "clear") {
      const { changeId } = event;
      if (event.type === "context.started") {
        const facts: EveEvent[] = [];
        if (!clearing.has(changeId)) {
          facts.push({ type: "delivery.admitted", data: { deliveryId: changeId, source: { control: "clear" } } });
        }
        clearing.add(changeId);
        facts.push({ type: "context.started", data: { changeId, kind: "clear", cause: { deliveryId: changeId } } });
        return { lines: [commit(atMs, ...facts)], ended: false };
      }
      clearing.delete(changeId);
      cleared = true;
      return {
        lines: [
          commit(
            atMs,
            { type: "context.settled", data: { changeId, kind: "clear", outcome: "completed", selects: null } },
            { type: "delivery.settled", data: { deliveryId: changeId, outcome: "applied" } },
          ),
        ],
        ended: false,
      };
    }

    if (!turnOpen) {
      if (event.type === "task.ended") {
        const fact = taskFact(event);
        if (fact !== undefined) return { lines: [commit(atMs, fact)], ended: false };
      }
      return { lines: [], ended: false };
    }

    const taskId = event.type === "child.opened" ? startedTasks.get(event.owner.callId) : undefined;
    const tFact = taskFact(event, taskId === undefined ? scope : { ...scope, taskId });
    if (tFact !== undefined) {
      if (event.type === "call.started" && event.taskId !== undefined) startedTasks.set(event.callId, event.taskId);
      return { lines: [commit(atMs, tFact)], ended: false };
    }

    switch (event.type) {
      case "call.requested":
      case "call.started":
      case "call.settled":
      case "interaction.opened":
      case "interaction.settled":
      case "response.submitted":
      case "response.admitted":
      case "response.settled":
      case "turn.paused": {
        const facts: EveEvent[] = [];
        if (event.type === "response.submitted" && tables.deliveries[event.deliveryId] === undefined) {
          facts.push(
            { type: "delivery.admitted", data: { deliveryId: event.deliveryId, source: { channel: channelSource } } },
            { type: "delivery.consumed", scope, data: { deliveryId: event.deliveryId, turnId, parts: [] } },
          );
        }
        const { type, at: _at, ...data } = event;
        facts.push({ type, scope, data } as EveEvent);
        if (event.type === "response.settled") {
          const deliveryId = tables.responses[event.responseId]?.deliveryId;
          if (
            deliveryId !== undefined &&
            !Object.values(tables.responses).some(
              (response) => response.deliveryId === deliveryId && response.responseId !== event.responseId && response.status !== "settled",
            )
          ) {
            facts.push({ type: "delivery.settled", data: { deliveryId, outcome: "applied", turnId } });
          }
        }
        if (event.type === "turn.paused") facts.push(...settleOpenDeliveries("awaiting-input"));
        return { lines: [commit(atMs, ...facts)], ended: false };
      }

      case "call.progress":
        return {
          lines: [{ progress: { type: "call.progress", scope, data: { callId: event.callId, output: event.output as never } } }],
          ended: false,
        };

      case "tool.call":
        if (event.channelProjected) return { lines: [], ended: false };
        return {
          lines: [
            commit(
              atMs,
              {
                type: "call.requested",
                scope,
                data: {
                  callId: event.callId,
                  owner: { turnId },
                  capability: { kind: "tool", name: event.tool },
                  input: event.input as never,
                },
              },
              ...(event.delegated ? [] : [{ type: "call.started" as const, scope, data: { callId: event.callId } }]),
            ),
          ],
          ended: false,
        };

      case "question.asked":
        return {
          lines: [
            commit(
              atMs,
              {
                type: "interaction.opened",
                scope,
                data: {
                  interactionId: event.callId,
                  subject: { callId: event.callId },
                  request: { kind: "question", ...event.question } as never,
                },
              },
              { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId: event.callId }] } },
              ...settleOpenDeliveries("awaiting-input"),
            ),
          ],
          ended: false,
        };

      case "signin.asked": {
        const { type: _type, attemptId, name, callId: _call, tool: _tool, principalId, ...challenge } = event;
        return {
          lines: [
            commit(
              atMs,
              {
                type: "interaction.opened",
                scope,
                data: {
                  interactionId: attemptId,
                  subject: { turnId },
                  request: {
                    kind: "sign-in",
                    prompt: event.instructions ?? `Authorization required for ${name}`,
                    ...(event.url !== undefined && { link: { url: event.url } }),
                    signIn: { name, ...challenge },
                  },
                  ...(principalId !== undefined && { audience: { principalIds: [principalId] } }),
                },
              },
              { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId: attemptId }] } },
            ),
          ],
          ended: false,
        };
      }

      case "signin.settled": {
        if (tables.interactions[event.attemptId]?.status !== "open") return { lines: [], ended: false };
        const { attemptId: interactionId, outcome, reason } = event;
        return {
          lines: [commit(atMs, { type: "interaction.settled", scope, data: { interactionId, outcome, ...(reason !== undefined && { reason }) } })],
          ended: false,
        };
      }

      case "tool.result": {
        if (event.channelProjected || startedTasks.has(event.callId)) return { lines: [], ended: false };
        const facts: EveEvent[] = [];
        if (
          tables.interactions[event.callId]?.status === "open" &&
          (event.output as { status?: string } | null)?.status === "answered" &&
          !answeredByMessage.has(event.callId)
        ) {
          const deliveryId = `answer_${event.callId}`;
          facts.push({ type: "delivery.admitted", data: { deliveryId, source: { channel: channelSource } } });
          openDeliveries.push(deliveryId);
        }
        facts.push(
          ...settleQuestion(tables, scope, event.callId, event.output),
          { type: "call.settled", scope, data: { callId: event.callId, outcome: "completed", output: event.output as never } },
        );
        return { lines: [commit(atMs, ...facts)], ended: false };
      }

      case "tool.error": {
        if (event.channelProjected || startedTasks.has(event.callId)) return { lines: [], ended: false };
        const error: ErrorInfo = { code: "TOOL_FAILED", message: event.message };
        return {
          lines: [
            commit(
              atMs,
              ...settleQuestion(tables, scope, event.callId, undefined, event.message),
              { type: "call.settled", scope, data: { callId: event.callId, outcome: "failed", error } },
            ),
          ],
          ended: false,
        };
      }

      case "turn.end": {
        const facts: EveEvent[] = [];
        if (runOpen) {
          const id = runId();
          facts.push({ type: "model.settled", scope: { turnId, runId: id }, data: { runId: id, outcome: "completed" } });
          runOpen = false;
        }
        const reply: string[] = [];
        if (event.data !== undefined) {
          const partId = `${turnId}:${step}:result`;
          reply.push(partId);
          facts.push({
            type: "content.completed",
            scope,
            data: { partId, kind: "result", value: event.data as never, phase: "reply" },
          });
        } else if (event.text !== "") {
          const partId = [...textParts.values()].at(-1)?.partId ?? `${turnId}:${step}:reply`;
          reply.push(partId);
          facts.push({
            type: "content.completed",
            scope,
            data: { partId, kind: "text", value: event.text, phase: "reply" },
          });
        }
        facts.push(
          { type: "turn.settled", scope, data: { turnId, outcome: "completed", reply } },
          ...settleOpenDeliveries("handled"),
        );
        turnOpen = false;
        turns += 1;
        return { lines: [commit(atMs, ...facts)], ended: true };
      }

      case "turn.error": {
        const facts: EveEvent[] = [];
        const error: ErrorInfo = { code: "TURN_FAILED", message: event.message };
        if (runOpen) {
          const id = runId();
          facts.push({ type: "model.settled", scope: { turnId, runId: id }, data: { runId: id, outcome: "failed", error } });
          runOpen = false;
        }
        const waited = Object.values(tables.interactions).filter((row) => row.status === "open");
        const ran = Object.values(tables.calls).filter(
          (row) => row.status !== "settled" && "turnId" in row.owner && row.owner.turnId === turnId,
        );
        facts.push(
          ...waited.map((row): EveEvent => ({
            type: "interaction.settled",
            scope,
            data: { interactionId: row.interactionId, outcome: "interrupted", reason: "Turn failed." },
          })),
          ...ran.map((row): EveEvent => ({
            type: "call.settled",
            scope,
            data: { callId: row.callId, outcome: "interrupted", reason: "turn-failed" },
          })),
          { type: "turn.settled", scope, data: { turnId, outcome: "failed", error } },
          ...settleOpenDeliveries("failed"),
        );
        turnOpen = false;
        turns += 1;
        return { lines: [commit(atMs, ...facts)], ended: true };
      }

      case "turn.cancelled": {
        const facts: EveEvent[] = [];
        const hookSlug = options.getCancelledByHook?.();
        const cancelId = event.id;
        const isHookCancel = hookSlug !== undefined || (cancelId !== undefined && cancelId.startsWith("hook:"));
        const resolvedHook = hookSlug ?? (cancelId?.startsWith("hook:") ? cancelId.slice("hook:".length) : undefined);

        if (cancelId !== undefined && !isHookCancel) {
          facts.push({
            type: "delivery.admitted",
            data: { deliveryId: cancelId, source: { control: event.clear ? "clear" : "cancel" } },
          });
        }
        if (runOpen) {
          const id = runId();
          facts.push({ type: "model.settled", scope: { turnId, runId: id }, data: { runId: id, outcome: "interrupted" } });
          runOpen = false;
        }
        const waited = Object.values(tables.interactions).filter((row) => row.status === "open");
        const ran = Object.values(tables.calls).filter(
          (row) => row.status !== "settled" && "turnId" in row.owner && row.owner.turnId === turnId,
        );
        const cause: Cause | undefined = resolvedHook !== undefined
          ? { hook: resolvedHook }
          : cancelId !== undefined
            ? { deliveryId: cancelId }
            : undefined;
        facts.push(
          ...waited.map((row): EveEvent => ({
            type: "interaction.settled",
            scope,
            data: { interactionId: row.interactionId, outcome: "interrupted", reason: "Cancelled." },
          })),
          ...ran.map((row): EveEvent => ({
            type: "call.settled",
            scope,
            data: { callId: row.callId, outcome: "interrupted", reason: "turn-cancelled" },
          })),
          {
            type: "turn.settled",
            scope,
            data: { turnId, outcome: "cancelled", ...(cause !== undefined && { cause }) },
          },
          ...settleOpenDeliveries("handled"),
        );
        if (cancelId !== undefined && !isHookCancel) {
          if (event.clear) clearing.add(cancelId);
          else facts.push({ type: "delivery.settled", data: { deliveryId: cancelId, outcome: "applied", turnId } });
        }
        turnOpen = false;
        turns += 1;
        return { lines: [commit(atMs, ...facts)], ended: true };
      }

      default:
        return { lines: [], ended: false };
    }
  };

  return {
    openingLinesForMessages,
    translateItem,
    state: () => ({ sessionStarted, cleared, turns }),
  };
}

interface RunnerState {
  readonly hooks: readonly LoadedHook[];
  readonly agent: string;
  readonly sessionId: string;
  readonly turn: { readonly id: string; readonly sequence: number } | null;
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly channel: DynamicChannel | null;
  readonly parent?: HookOpeningInput["parent"];
  readonly tables: Tables;
  readonly previews: SessionPreviews;
  readonly memos: Record<string, Record<string, JSONValue>>;
  readonly abortSignal: AbortSignal;
  readonly getSandbox?: () => Promise<RuntimeSandboxSession>;
  readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
  readonly allowTurnErrors: boolean;
  cancelledByHook?: string;
  cancel?: { readonly hook: string; readonly reason?: string };
  end?: HookEndRequest;
  continuations: HookContinuation[];
  error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}

function dynamicTurnOf(tables: Tables, turnId: string | undefined): DynamicTurn | null {
  const id = turnId ?? tables.session.latestTurnId;
  if (id === undefined) return null;
  const row = tables.turns[id];
  if (row === undefined) return null;
  const input: UserPart[] = [];
  for (const delivery of Object.values(tables.deliveries)) {
    if (delivery.turnId === id && delivery.parts !== undefined) {
      input.push(...delivery.parts);
    }
  }
  const status: DynamicTurn["status"] =
    row.status === "settled"
      ? "settled"
      : Object.values(tables.interactions).some((item) => item.status === "open")
        ? "paused"
        : "running";
  return { id, status, input };
}

function openHookMemo(
  sessionId: string,
  memoScope: string,
  prior: Record<string, JSONValue> | undefined,
  abortSignal: AbortSignal,
) {
  const seen = new Set<string>();
  const used: Record<string, JSONValue> = {};
  let closed = false;
  const memo: Memo = async <T>(
    key: unknown,
    run: (info: { abortSignal: AbortSignal; idempotencyKey: string }) => T | Promise<T>,
  ): Promise<T> => {
    if (closed) throw new Error("ctx.memo is only available while the hook handler is running.");
    const safeKey = plainJson(key, "A hook memo key");
    assertJsonBudget(safeKey, MEMO_KEY_MAX_BYTES, "A hook memo key");
    const id = digest(JSON.stringify([memoScope, canonicalJson(safeKey)]));
    if (seen.has(id)) throw new Error("A hook handler used the same memo key twice in one run.");
    seen.add(id);
    let value: JSONValue;
    if (prior !== undefined && Object.hasOwn(prior, id)) {
      value = prior[id]!;
    } else {
      const idempotencyKey = `${sessionId}:${memoScope}:memo:${id}`;
      value = plainJson((await run({ abortSignal, idempotencyKey })) ?? null, "A hook memo value");
      assertJsonBudget(value, MEMO_VALUE_MAX_BYTES, "A hook memo value");
    }
    if (closed) throw new Error("ctx.memo finished after the hook handler settled.");
    used[id] = value;
    return structuredClone(value) as T;
  };
  return {
    memo,
    used: () => used,
    close: () => {
      closed = true;
    },
  };
}

async function dispatchHookLine(
  state: RunnerState,
  line: HookLine,
  linePosition: number,
  duringTurn: boolean,
): Promise<void> {
  foldLine(state.tables, line as StoredLine, linePosition, {
    retention: "operational",
    previews: state.previews,
  });
  const view = snapshotOf(state.tables, state.previews);
  const now = "at" in line ? new Date(line.at) : new Date();

  const invocations: {
    readonly hook: LoadedHook;
    readonly key: HookEventKey;
    readonly event: EveEvent;
    readonly position: FactPosition;
  }[] = [];

  if ("progress" in line) {
    const key = line.progress.type as HookEventKey;
    for (const hook of state.hooks) {
      if (hook.definition.events[key] !== undefined) {
        invocations.push({ hook, key, event: line.progress, position: { line: linePosition, index: 0 } });
      }
    }
  } else {
    for (const [index, fact] of line.facts.entries()) {
      const key = fact.type as HookEventKey;
      const position: FactPosition = { line: linePosition, index };
      for (const hook of state.hooks) {
        if (hook.definition.events[key] !== undefined) {
          invocations.push({ hook, key, event: fact, position });
        }
      }
      for (const hook of state.hooks) {
        if (hook.definition.events["*"] !== undefined) {
          invocations.push({ hook, key: "*", event: fact, position });
        }
      }
    }
  }

  for (const { hook, key, event, position } of invocations) {
    const handler = hook.definition.events[key] as
      | ((event: EveEvent, ctx: HookContext) => void | Promise<void>)
      | undefined;
    if (handler === undefined) continue;

    const hookId = `hook:${hook.slug}`;
    const memoScope = `${hookId}#${key}`;
    const idempotencyKey = `${state.sessionId}:${hookId}:${position.line}.${position.index}:${key}`;
    const memos = openHookMemo(state.sessionId, memoScope, state.memos[memoScope], state.abortSignal);
    let settled = false;
    const requestedCancels: { readonly reason?: string }[] = [];
    const requestedEnds: HookEndRequest[] = [];
    const requestedContinuations: HookContinuation[] = [];

    const assertOpen = (method: string) => {
      if (!settled) return;
      throw new Error(
        `Hook "${hook.logicalPath}" called ctx.${method}() after its handler settled. Await the work that calls it before the handler returns.`,
      );
    };

    const cancel = (reason?: string): void => {
      assertOpen("cancel");
      requestedCancels.push(reason === undefined ? {} : { reason });
    };

    const end = (reason?: string): void => {
      assertOpen("end");
      if (event.type === "session.ended") return;
      requestedEnds.push(reason === undefined ? { hook: hook.slug } : { hook: hook.slug, reason });
    };

    const continueTurn = (message: MessageContent, options: HookContinueOptions = {}): HookContinueResult => {
      assertOpen("continue");
      const text = textOf(message).trim();
      if (text === "") {
        throw new TypeError(`Hook "${hook.logicalPath}" called ctx.continue() without a message.`);
      }
      if (event.type !== "turn.settled") return { queued: false, reason: "not-settled" };
      const settledTurn = event.data as TurnSettledData;
      const cancelledHere =
        settledTurn.outcome === "cancelled" &&
        state.cancelledByHook !== undefined &&
        state.cancelledByHook === hook.slug;
      if (settledTurn.outcome !== "completed" && !cancelledHere) {
        return { queued: false, reason: "not-completed" };
      }
      const existing = [...state.continuations, ...requestedContinuations];
      if (existing.some((entry) => entry.slug === hook.slug)) {
        return { queued: false, reason: "already-queued" };
      }
      if (
        existing.length > 0 &&
        principalKey(existing[0]!.auth, state.auth.current) !== principalKey(options.auth, state.auth.current)
      ) {
        return { queued: false, reason: "auth-conflict" };
      }
      requestedContinuations.push({
        slug: hook.slug,
        text,
        ...(options.context !== undefined && { context: options.context }),
        ...(options.auth !== undefined && { auth: options.auth }),
      });
      return { queued: true };
    };

    const baseCtx: HookBaseContext = {
      session: {
        id: state.sessionId,
        auth: state.auth,
        turn: state.turn ?? { id: "", sequence: 0 },
        ...(state.parent !== undefined && { parent: state.parent }),
      },
      agent: { name: state.agent },
      channel: state.channel,
      position,
      view,
      turn: dynamicTurnOf(state.tables, state.turn?.id),
      now,
      occurrence: { idempotencyKey, abortSignal: state.abortSignal },
      memo: memos.memo,
      getSandbox: state.getSandbox ?? (() => Promise.reject(new Error("This agent has no sandbox."))),
      cancel,
      end,
    };
    const ctx = (
      HOOK_CONTINUE_KEYS[key] ? { ...baseCtx, continue: continueTurn } : baseCtx
    ) as HookContext;

    try {
      await handler(event, ctx);
      settled = true;
      const used = memos.used();
      if (Object.keys(used).length > 0) {
        state.memos[memoScope] = used;
      } else {
        delete state.memos[memoScope];
      }
      // Apply queued commands only after the handler succeeds without throwing.
      if (requestedEnds.length > 0 && state.end === undefined) {
        state.end = requestedEnds[0];
        if (duringTurn && state.turn !== null && event.type !== "turn.settled") {
          state.cancelledByHook ??= hook.slug;
          await state.onAction?.({
            type: "end",
            turnId: state.turn.id,
            hook: hook.slug,
            ...(state.end!.reason !== undefined && { reason: state.end!.reason }),
          });
        }
      } else if (requestedCancels.length > 0 && state.cancel === undefined) {
        const first = requestedCancels[0]!;
        state.cancel = { hook: hook.slug, ...(first.reason !== undefined && { reason: first.reason }) };
        if (duringTurn && state.turn !== null && event.type !== "turn.settled") {
          state.cancelledByHook ??= hook.slug;
          await state.onAction?.({
            type: "cancel",
            turnId: state.turn.id,
            hook: hook.slug,
            ...(first.reason !== undefined && { reason: first.reason }),
          });
        }
      }
      if (requestedContinuations.length > 0) {
        state.continuations.push(...requestedContinuations);
      }
    } catch (error) {
      settled = true;
      const used = memos.used();
      if (Object.keys(used).length > 0) {
        state.memos[memoScope] = { ...(state.memos[memoScope] ?? {}), ...used };
      }
      const message = errorMessage(error);
      if (state.allowTurnErrors && state.error === undefined) {
        const isDuring = duringTurn && event.type !== "turn.settled";
        state.error = { hook: hook.slug, message, duringTurn: isDuring };
        if (isDuring && state.turn !== null) {
          await state.onAction?.({ type: "fail", turnId: state.turn.id, hook: hook.slug, message });
        }
      }
    } finally {
      settled = true;
      memos.close();
    }
  }
}

export async function runOpeningHooksSegment(
  hooks: readonly LoadedHook[],
  input: HookOpeningInput,
  abortSignal: AbortSignal,
): Promise<HookOpeningResult> {
  const tables = restoreTables(input.cursor.tables);
  const previews = emptyPreviews();
  const memos = structuredClone(input.cursor.memos ?? {});
  const translator = createHookLineTranslator({
    agent: input.agent,
    sessionId: input.sessionId,
    turnId: input.turnId,
    turns: input.cursor.turns,
    model: input.model,
    channel: input.channel,
    auth: input.auth,
    parent: input.parent,
    tables,
    sessionStarted: input.cursor.sessionStarted === true,
    cleared: input.cursor.cleared === true,
  });

  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId: input.sessionId,
    turn: { id: input.turnId, sequence: input.sequence },
    auth: input.auth,
    channel: input.channel,
    parent: input.parent,
    tables,
    previews,
    memos,
    abortSignal,
    allowTurnErrors: true,
    continuations: [],
  };

  let linePos = input.cursor.line;
  const lines = translator.openingLinesForMessages(input.messages, input.now);
  for (const line of lines) {
    await dispatchHookLine(runner, line, linePos, true);
    linePos += 1;
  }

  const st = translator.state();
  const cursor = compactCursor({
    offset: input.afterOffset,
    line: linePos,
    turns: st.turns,
    ...(st.sessionStarted && { sessionStarted: true as const }),
    ...(st.cleared && { cleared: true as const }),
    ...(input.cursor.hasClear && { hasClear: true as const }),
    ...(input.cursor.hasSessionEnd && { hasSessionEnd: true as const }),
    tables: plainTables(tables),
    memos,
  });

  return {
    cursor,
    ...(runner.cancel !== undefined && { cancel: runner.cancel }),
    ...(runner.end !== undefined && { end: runner.end }),
    ...(runner.error !== undefined && { error: { hook: runner.error.hook, message: runner.error.message } }),
  };
}

export async function runTurnHooksSegment(
  hooks: readonly LoadedHook[],
  input: HookTurnInput,
  items: AsyncIterable<StreamItem>,
  options: {
    readonly abortSignal: AbortSignal;
    readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
    readonly checkpoint?: (state: HookCheckpoint) => void;
    readonly prior?: HookCheckpoint;
  },
): Promise<HookTurnResult> {
  const baseCursor = options.prior?.cursor ?? input.cursor;
  const tables = restoreTables(baseCursor.tables);
  const previews = restorePreviews(baseCursor.previews);
  const memos = structuredClone(baseCursor.memos ?? {});
  let linePos = baseCursor.line;

  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId: input.sessionId,
    turn: { id: input.turnId, sequence: input.sequence },
    auth: input.auth,
    channel: input.channel,
    parent: input.parent,
    tables,
    previews,
    memos,
    abortSignal: options.abortSignal,
    onAction: options.onAction,
    allowTurnErrors: true,
    cancelledByHook: options.prior?.cancelledByHook ?? input.cancelledByHook,
    cancel: options.prior?.cancel,
    end: options.prior?.end,
    continuations: [...(options.prior?.continuations ?? [])],
    error: options.prior?.error,
  };

  const translator = createHookLineTranslator({
    agent: input.agent,
    sessionId: input.sessionId,
    turnId: input.turnId,
    turns: baseCursor.turns,
    model: input.model,
    channel: input.channel,
    auth: input.auth,
    parent: input.parent,
    tables,
    sessionStarted: baseCursor.sessionStarted === true,
    cleared: baseCursor.cleared === true,
    openingHandled: input.openingHandled === true || options.prior !== undefined,
    messageAuth: input.messageAuth,
    messageHooks: input.messageHooks,
    getCancelledByHook: () => runner.cancelledByHook,
  });

  let offset = baseCursor.offset;
  let ended = false;
  for await (const item of items) {
    const result = translator.translateItem(item);
    for (const line of result.lines) {
      await dispatchHookLine(runner, line, linePos, true);
      linePos += 1;
    }
    offset = item.offset + 1;
    ended = result.ended;
    const st = translator.state();
    const snap = compactCursor({
      offset,
      line: linePos,
      turns: st.turns,
      ...(st.sessionStarted && { sessionStarted: true as const }),
      ...(st.cleared && { cleared: true as const }),
      ...(baseCursor.hasClear && { hasClear: true as const }),
      ...(baseCursor.hasSessionEnd && { hasSessionEnd: true as const }),
      tables: plainTables(tables),
      ...(ended ? {} : { previews: JSON.parse(JSON.stringify(previews)) }),
      memos,
    });
    options.checkpoint?.({
      cursor: snap,
      ...(runner.cancelledByHook !== undefined && { cancelledByHook: runner.cancelledByHook }),
      ...(runner.cancel !== undefined && { cancel: runner.cancel }),
      ...(runner.end !== undefined && { end: runner.end }),
      continuations: runner.continuations,
      ...(runner.error !== undefined && { error: runner.error }),
    });
    if (ended) break;
  }

  const st = translator.state();
  const finalCursor = compactCursor({
    offset,
    line: linePos,
    turns: st.turns,
    ...(st.sessionStarted && { sessionStarted: true as const }),
    ...(st.cleared && { cleared: true as const }),
    ...(baseCursor.hasClear && { hasClear: true as const }),
    ...(baseCursor.hasSessionEnd && { hasSessionEnd: true as const }),
    tables: plainTables(tables),
    memos,
  });

  return {
    cursor: finalCursor,
    continuations: runner.end !== undefined ? [] : runner.continuations,
    ...(runner.cancel !== undefined && { cancel: runner.cancel }),
    ...(runner.end !== undefined && { end: runner.end }),
    ...(runner.error !== undefined && { error: runner.error }),
  };
}

export async function runClearHooksSegment(
  hooks: readonly LoadedHook[],
  input: HookClearInput,
  abortSignal: AbortSignal,
): Promise<HookClearResult> {
  const tables = restoreTables(input.cursor.tables);
  const previews = emptyPreviews();
  const memos = structuredClone(input.cursor.memos ?? {});
  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId: input.sessionId,
    turn: null,
    auth: input.auth,
    channel: input.channel,
    parent: input.parent,
    tables,
    previews,
    memos,
    abortSignal,
    allowTurnErrors: false,
    continuations: [],
  };

  let linePos = input.cursor.line;
  const at = new Date(input.now).toISOString();
  const lines: HookLine[] = [
    {
      at,
      facts: [
        { type: "delivery.admitted", data: { deliveryId: input.changeId, source: { control: "clear" } } },
        { type: "context.started", data: { changeId: input.changeId, kind: "clear", cause: { deliveryId: input.changeId } } },
      ],
    },
    {
      at,
      facts: [
        { type: "context.settled", data: { changeId: input.changeId, kind: "clear", outcome: "completed", selects: null } },
        { type: "delivery.settled", data: { deliveryId: input.changeId, outcome: "applied" } },
      ],
    },
  ];
  for (const line of lines) {
    await dispatchHookLine(runner, line, linePos, false);
    linePos += 1;
  }

  return {
    cursor: compactCursor({
      offset: input.afterOffset,
      line: linePos,
      turns: input.cursor.turns,
      ...(input.cursor.sessionStarted && { sessionStarted: true as const }),
      cleared: true,
      ...(input.cursor.hasClear && { hasClear: true as const }),
      ...(input.cursor.hasSessionEnd && { hasSessionEnd: true as const }),
      tables: plainTables(tables),
      memos,
    }),
    ...(runner.end !== undefined && { end: runner.end }),
  };
}

export async function runSessionEndHooksSegment(
  hooks: readonly LoadedHook[],
  input: HookEndInput,
  abortSignal: AbortSignal,
): Promise<void> {
  const tables = restoreTables(input.cursor.tables);
  const previews = emptyPreviews();
  const memos = structuredClone(input.cursor.memos ?? {});
  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId: input.sessionId,
    turn: null,
    auth: input.auth,
    channel: input.channel,
    parent: input.parent,
    tables,
    previews,
    memos,
    abortSignal,
    allowTurnErrors: false,
    continuations: [],
  };
  const line: HookLine = {
    at: new Date(input.now).toISOString(),
    facts: [
      {
        type: "session.ended",
        data: {
          outcome: input.outcome,
          ...(input.cause !== undefined && { cause: input.cause }),
          ...(input.error !== undefined && { error: input.error }),
        },
      },
    ],
  };
  await dispatchHookLine(runner, line, input.cursor.line, false);
}
