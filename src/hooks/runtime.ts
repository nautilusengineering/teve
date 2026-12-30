// Worker-side execution engine for agent/hooks/*.ts (Node/activity only, never imported by workflow.ts).
import type { DynamicChannel } from "../define.js";
import { restoreTables, type StreamItem, textOf, translator } from "../channels/deliver.js";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import { taskFact } from "../channels/task-facts.js";
import { carriedDynamicMemos } from "../dynamic-state.js";
import { dynamicMemos, plainJson } from "../dynamic-step.js";
import { identified, samePrincipal } from "../interactions.js";
import { utf8Length } from "../shared.js";
import {
  type DynamicMemoBank,
  EVENTS_TOPIC,
  MODEL_TOPIC,
  type PublishedEvent as TeveEvent,
  turnIdOf,
} from "../types.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import { authoringEventTypes } from "../vendor/eve/protocol/session-events/authoring.js";
import type {
  CommitLine,
  FactPosition,
  JsonValue,
  Principal,
  Scope,
  StoredLine,
  UserPart,
} from "../vendor/eve/protocol/session-events/envelope.js";
import type { EmitDataOptions } from "../vendor/eve/protocol/session-events/families/data.js";
import type { DeliverySource } from "../vendor/eve/protocol/session-events/families/delivery.js";
import type { TurnSettledData } from "../vendor/eve/protocol/session-events/families/turn.js";
import { emptyPreviews, foldLine } from "../vendor/eve/protocol/session-projection/fold.js";
import { snapshotOf } from "../vendor/eve/protocol/session-projection/session-view.js";
import type { SessionPreviews, SessionView as Tables } from "../vendor/eve/protocol/session-projection/tables.js";
import {
  assertHookForm,
  HOOK_CONTINUE_KEYS,
  type HookBaseContext,
  type HookContext,
  type HookContinueOptions,
  type HookContinueResult,
  type HookDefinition,
  type HookEventKey,
} from "../vendor/eve/definitions/authoring/hook.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import type { RuntimeSandboxSession } from "../vendor/eve/shared/sandbox-session.js";
import type { DynamicTurn } from "./shims/dynamic.js";
import type {
  HookActionSignal,
  HookAuth,
  HookContinuation,
  HookCursor,
  HookDelivery,
  HookEmittedData,
  HookEndRequest,
  HookLinesInput,
  HookLinesResult,
  HookTurnInput,
  HookTurnResult,
} from "./types.js";

const VALID_EVENT_KEYS: ReadonlySet<string> = new Set<string>(["*", ...authoringEventTypes]);
const HOOK_TABLES_MAX_BYTES = 48 * 1024;
const HOOK_MEMOS_MAX_BYTES = 32 * 1024;
const HOOK_DATA_ITEM_MAX_BYTES = 16 * 1024;
const HOOK_DATA_MAX_ITEMS = 64;
const HOOK_DATA_MAX_BYTES = 128 * 1024;
const HOOK_MEMO_REVISION = "hooks";

/** Validated hook module loaded from `agent/hooks/`. */
export interface LoadedHook {
  readonly extension?: true;
  readonly slug: string;
  readonly logicalPath: string;
  readonly definition: HookDefinition;
}

export function readHook(logicalPath: string, slug: string, value: unknown): LoadedHook {
  assertHookForm(value, logicalPath);
  const { events } = value as { events: Record<string, unknown> };
  for (const [key, handler] of Object.entries(events)) {
    if (!VALID_EVENT_KEYS.has(key)) throw new Error(`${logicalPath} has unknown hook event "${key}".`);
    if (handler !== undefined && typeof handler !== "function") {
      throw new Error(`${logicalPath} event handler "${key}" must be a function.`);
    }
  }
  return { slug, logicalPath, definition: value as HookDefinition };
}

export type HookLine = StoredLine<EveEvent, EveEvent>;

export interface HookCheckpoint {
  readonly cursor: HookCursor;
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly continuations: readonly HookContinuation[];
  readonly emittedData?: readonly HookEmittedData[];
  readonly error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const hookSlugOfCancel = (id: string | undefined): string | undefined =>
  id?.startsWith("hook:") ? id.slice("hook:".length) : undefined;
const sourceNameOfChannel = (channel: DynamicChannel | null): string =>
  channel === null ? "direct" : channel.name ?? channel.kind;
const plainJsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const emittedDataSize = (entry: HookEmittedData): number => utf8Length(JSON.stringify(entry));

function resolveEmittedScope(
  event: EveEvent,
  turnId: string | undefined,
  requested: EmitDataOptions["scope"],
  logicalPath: string,
): Scope | undefined {
  const inherited = "scope" in event ? event.scope : undefined;
  if (requested === "session") return undefined;
  if (requested === "turn") {
    const targetTurnId = inherited?.turnId ?? turnId;
    if (targetTurnId === undefined) {
      throw new Error(
        `Hook "${logicalPath}" called ctx.emitData() with scope "turn" outside a turn. Pass scope "session" or omit scope.`,
      );
    }
    return { turnId: targetTurnId };
  }
  if (inherited === undefined) return undefined;
  const scope: { turnId?: string; taskId?: string; runId?: string; changeId?: string } = {};
  if (inherited.turnId !== undefined) scope.turnId = inherited.turnId;
  if (inherited.taskId !== undefined) scope.taskId = inherited.taskId;
  if (inherited.runId !== undefined) scope.runId = inherited.runId;
  if (inherited.changeId !== undefined) scope.changeId = inherited.changeId;
  return Object.keys(scope).length > 0 ? scope : undefined;
}

function principalOfAuth(auth: SessionAuthContext | null | undefined): Principal | undefined {
  if (auth == null) return undefined;
  return { id: auth.principalId, type: auth.principalType, ...(auth.issuer !== undefined && { issuer: auth.issuer }) };
}

function sameCaller(
  left: SessionAuthContext | null | undefined,
  right: SessionAuthContext | null | undefined,
  fallback: SessionAuthContext | null,
): boolean {
  const a = left === undefined ? fallback : left;
  const b = right === undefined ? fallback : right;
  return (!identified(a) && !identified(b)) || samePrincipal(a, b);
}

function restorePreviews(saved: unknown): SessionPreviews {
  const previews = emptyPreviews();
  if (typeof saved !== "object" || saved === null) return previews;
  const raw = saved as { calls?: Record<string, unknown>; parts?: Record<string, unknown> };
  if (raw.calls && typeof raw.calls === "object") Object.assign(previews.calls, raw.calls);
  if (raw.parts && typeof raw.parts === "object") Object.assign(previews.parts, raw.parts);
  return previews;
}

/** Bound hook tables and memos so Temporal activity results and Continue-As-New stay well within payload limits. */
export function compactCursor(cursor: HookCursor): HookCursor {
  let tables = cursor.tables;
  if (tables !== undefined && utf8Length(JSON.stringify(tables)) > HOOK_TABLES_MAX_BYTES) {
    const copy = plainJsonCopy(tables) as Record<string, unknown>;
    for (const row of Object.values((copy.calls ?? {}) as Record<string, Record<string, unknown>>)) {
      if (row.status === "settled") {
        delete row.output;
        delete row.input;
      }
    }
    for (const row of Object.values((copy.parts ?? {}) as Record<string, Record<string, unknown>>)) {
      if (typeof row.value === "string" && row.value.length > 512) row.value = `${row.value.slice(0, 512)}…`;
      else if (typeof row.value === "object" && row.value !== null) delete row.value;
    }
    const openOnly = (table: unknown) =>
      Object.fromEntries(
        Object.entries((table ?? {}) as Record<string, { status?: string }>).filter(([, row]) => row.status !== "settled"),
      );
    tables = utf8Length(JSON.stringify(copy)) <= HOOK_TABLES_MAX_BYTES
      ? copy
      : {
          position: copy.position,
          session: copy.session,
          usage: copy.usage,
          calls: openOnly(copy.calls),
          changes: {},
          children: {},
          data: [],
          deliveries: openOnly(copy.deliveries),
          interactions: openOnly(copy.interactions),
          parts: {},
          responses: openOnly(copy.responses),
          runs: openOnly(copy.runs),
          tasks: {},
          turns: openOnly(copy.turns),
        };
  }
  const trimmedMemos = cursor.memos !== undefined && Object.keys(cursor.memos.entries).length > 0
    ? carriedDynamicMemos(cursor.memos, HOOK_MEMOS_MAX_BYTES)
    : undefined;
  return {
    offset: cursor.offset,
    line: cursor.line,
    turns: cursor.turns,
    events: cursor.events,
    ...(cursor.sessionStarted && { sessionStarted: true as const }),
    ...(cursor.cleared && { cleared: true as const }),
    ...(tables !== undefined && { tables }),
    ...(cursor.previews !== undefined && { previews: cursor.previews }),
    ...(trimmedMemos !== undefined && { memos: trimmedMemos }),
  };
}

export interface HookTranslatorOptions {
  readonly agent: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly turns: number;
  readonly model: string;
  readonly channel: DynamicChannel | null;
  readonly auth: HookAuth;
  readonly parent?: { readonly sessionId: string; readonly callId: string };
  readonly tables: Tables;
  readonly sessionStarted: boolean;
  readonly cleared: boolean;
  readonly deliveries?: readonly HookDelivery[];
  readonly onHookCancel?: (slug: string) => void;
}

/**
 * Translates raw Temporal stream items (`EVENTS_TOPIC` + `MODEL_TOPIC`) into eve `StoredLine`s
 * by layering session, delivery, and clear framing over `deliver.ts`'s shared `translator()`.
 */
export function createHookLineTranslator(options: HookTranslatorOptions) {
  const { tables, turnId } = options;
  const channelSource = sourceNameOfChannel(options.channel);
  const scope = { turnId };
  let sessionStarted = options.sessionStarted;
  let cleared = options.cleared;
  let turnOpen = tables.turns[turnId] !== undefined && tables.turns[turnId].status !== "settled";
  let turns = options.turns;
  const deliveryById = new Map((options.deliveries ?? []).map((entry) => [entry.id, entry]));
  const openDeliveries: string[] = turnOpen
    ? Object.entries(tables.deliveries)
        .filter(([, row]) => row.status !== "settled" && row.turnId === turnId)
        .map(([id]) => id)
    : [];
  const answeredByMessage = new Set<string>();
  const turnLines = translator(
    { sessionId: options.sessionId, turnId, channel: { name: channelSource, offset: 0 } },
    tables,
    {
      modelEvents: true,
      model: options.model,
      cancelCause: (id) => {
        const hook = hookSlugOfCancel(id);
        return hook !== undefined ? { hook } : id !== undefined ? { deliveryId: id } : undefined;
      },
    },
  );

  const commit = (atMs: number | undefined, ...facts: EveEvent[]): CommitLine<EveEvent> => ({
    at: new Date(atMs ?? Date.now()).toISOString(),
    facts,
  });

  const settleOpenDeliveries = (outcome: "handled" | "awaiting-input" | "failed"): EveEvent[] =>
    openDeliveries.splice(0).map((deliveryId): EveEvent => ({
      type: "delivery.settled",
      data: { deliveryId, outcome, turnId },
    }));

  const openingLinesForDeliveries = (deliveries: readonly HookDelivery[], atMs: number): HookLine[] => {
    const out: HookLine[] = [];
    if (!sessionStarted) {
      sessionStarted = true;
      out.push(commit(atMs, {
        type: "session.started",
        data: {
          runtime: { agentId: options.agent, eveVersion: "teve" },
          ...(options.parent !== undefined && {
            parent: { sessionId: options.parent.sessionId, callId: options.parent.callId },
          }),
        },
      }));
    }
    for (const delivery of deliveries) {
      const slugs = delivery.hookSlugs && delivery.hookSlugs.length > 0 ? delivery.hookSlugs : [undefined];
      const principal = principalOfAuth(delivery.auth);
      const facts: EveEvent[] = [];
      for (const [index, slug] of slugs.entries()) {
        const deliveryId = index === 0 ? delivery.id : `${delivery.id}:${slug}`;
        const source: DeliverySource = slug === undefined ? { channel: channelSource } : { channel: channelSource, hook: slug };
        facts.push({
          type: "delivery.admitted",
          data: { deliveryId, source, ...(principal !== undefined && { principal }), ...(delivery.reply && { reply: true }) },
        });
        if (!turnOpen) {
          const follows = turns > 0 && !cleared ? turnIdOf(turns - 1) : null;
          cleared = false;
          turnOpen = true;
          facts.push({ type: "turn.started", scope, data: { turnId, cause: { deliveryId }, follows } });
        }
        facts.push({
          type: "delivery.consumed",
          scope,
          data: { deliveryId, turnId, parts: delivery.reply ? [] : [{ kind: "text", text: delivery.text }] },
        });
        openDeliveries.push(deliveryId);
      }
      if (facts.length > 0) out.push(commit(atMs, ...facts));
    }
    return out;
  };

  const translateItem = (item: StreamItem): { lines: HookLine[]; ended: boolean } => {
    if (item.topic === MODEL_TOPIC) {
      return turnOpen ? { lines: turnLines.lines(item).lines, ended: false } : { lines: [], ended: false };
    }
    if (item.topic !== EVENTS_TOPIC) return { lines: [], ended: false };

    const event = item.data as TeveEvent;
    const atMs = event.at;
    if (event.type === "data.emitted") {
      return { lines: [], ended: false };
    }
    if (event.type === "cancel.ignored") {
      return {
        lines: [commit(
          atMs,
          { type: "delivery.admitted", data: { deliveryId: event.id, source: { control: "cancel" } } },
          { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored" } },
        )],
        ended: false,
      };
    }
    if (event.type === "message.withdrawn") {
      return {
        lines: [commit(
          atMs,
          { type: "delivery.admitted", data: { deliveryId: event.id, source: { channel: channelSource } } },
          { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored", reason: "withdrawn" } },
        )],
        ended: false,
      };
    }
    if (event.type === "message.reply") {
      const delivery = { id: event.id, text: "", auth: options.auth.current, reply: true as const };
      return { lines: openingLinesForDeliveries([delivery], atMs ?? Date.now()), ended: false };
    }
    if (event.type === "message.user") {
      const deliveryId = event.id ?? `message_${item.offset}`;
      if (event.answers !== undefined) answeredByMessage.add(event.answers);
      const delivery = deliveryById.get(deliveryId) ?? { id: deliveryId, text: event.text, auth: options.auth.current };
      return { lines: openingLinesForDeliveries([delivery], atMs ?? Date.now()), ended: false };
    }
    if ((event.type === "context.started" || event.type === "context.settled") && event.kind === "clear") {
      const { changeId } = event;
      if (event.type === "context.started") {
        const facts: EveEvent[] = [];
        if (tables.deliveries[changeId] === undefined) {
          facts.push({ type: "delivery.admitted", data: { deliveryId: changeId, source: { control: "clear" } } });
        }
        facts.push({ type: "context.started", data: { changeId, kind: "clear", cause: { deliveryId: changeId } } });
        return { lines: [commit(atMs, ...facts)], ended: false };
      }
      cleared = true;
      return {
        lines: [commit(
          atMs,
          { type: "context.settled", data: { changeId, kind: "clear", outcome: "completed", selects: null } },
          { type: "delivery.settled", data: { deliveryId: changeId, outcome: "applied" } },
        )],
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
    if (event.type === "call.progress") {
      return { lines: turnLines.lines(item).lines, ended: false };
    }

    const beforeFacts: EveEvent[] = [];
    if (
      event.type === "tool.result" &&
      tables.interactions[event.callId]?.status === "open" &&
      (event.output as { status?: string } | null)?.status === "answered" &&
      !answeredByMessage.has(event.callId)
    ) {
      const deliveryId = `answer_${event.callId}`;
      beforeFacts.push({ type: "delivery.admitted", data: { deliveryId, source: { channel: channelSource } } });
      openDeliveries.push(deliveryId);
    }
    if (event.type === "response.submitted" && tables.deliveries[event.deliveryId] === undefined) {
      beforeFacts.push(
        { type: "delivery.admitted", data: { deliveryId: event.deliveryId, source: { channel: channelSource } } },
        { type: "delivery.consumed", scope, data: { deliveryId: event.deliveryId, turnId, parts: [] } },
      );
    }
    const cancelHook = event.type === "turn.cancelled" ? hookSlugOfCancel(event.id) : undefined;
    if (cancelHook !== undefined) options.onHookCancel?.(cancelHook);
    if (event.type === "turn.cancelled" && event.id !== undefined && cancelHook === undefined) {
      beforeFacts.push({
        type: "delivery.admitted",
        data: { deliveryId: event.id, source: { control: event.clear ? "clear" : "cancel" } },
      });
    }

    const turnFacts = turnLines.lines(item).lines.flatMap((line) => ("facts" in line ? line.facts : []));
    const afterFacts: EveEvent[] = [];
    if (event.type === "response.settled") {
      const deliveryId = tables.responses[event.responseId]?.deliveryId;
      if (
        deliveryId !== undefined &&
        !Object.values(tables.responses).some(
          (row) => row.deliveryId === deliveryId && row.responseId !== event.responseId && row.status !== "settled",
        )
      ) {
        afterFacts.push({ type: "delivery.settled", data: { deliveryId, outcome: "applied", turnId } });
      }
    }
    if (turnFacts.some((fact) => fact.type === "turn.paused")) {
      afterFacts.push(...settleOpenDeliveries("awaiting-input"));
    }
    let ended = false;
    if (event.type === "turn.end" || event.type === "turn.error" || event.type === "turn.cancelled") {
      afterFacts.push(...settleOpenDeliveries(event.type === "turn.error" ? "failed" : "handled"));
      if (event.type === "turn.cancelled" && event.id !== undefined && cancelHook === undefined && !event.clear) {
        afterFacts.push({ type: "delivery.settled", data: { deliveryId: event.id, outcome: "applied", turnId } });
      }
      turnOpen = false;
      turns += 1;
      ended = true;
    }

    const facts = [...beforeFacts, ...turnFacts, ...afterFacts];
    return { lines: facts.length > 0 ? [commit(atMs, ...facts)] : [], ended };
  };

  return {
    openingLinesForDeliveries,
    translateItem,
    state: () => ({ sessionStarted, cleared, turns }),
  };
}

interface RunnerState {
  readonly hooks: readonly LoadedHook[];
  readonly agent: string;
  readonly sessionId: string;
  readonly turn: { readonly id: string; readonly sequence: number } | null;
  readonly auth: HookAuth;
  readonly channel: DynamicChannel | null;
  readonly parent?: HookTurnInput["parent"];
  readonly tables: Tables;
  readonly previews: SessionPreviews;
  memos: DynamicMemoBank;
  readonly abortSignal: AbortSignal;
  readonly getSandbox?: () => Promise<RuntimeSandboxSession>;
  readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
  readonly allowTurnErrors: boolean;
  cancelledByHook?: string;
  cancel?: { readonly hook: string; readonly reason?: string };
  end?: HookEndRequest;
  continuations: HookContinuation[];
  emittedData: HookEmittedData[];
  emittedDataBytes: number;
  error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}

function dynamicTurnOf(tables: Tables, turnId: string | undefined): DynamicTurn | null {
  const id = turnId ?? tables.session.latestTurnId;
  if (id === undefined) return null;
  const row = tables.turns[id];
  if (row === undefined) return null;
  const input: UserPart[] = [];
  for (const delivery of Object.values(tables.deliveries)) {
    if (delivery.turnId === id && delivery.parts !== undefined) input.push(...delivery.parts);
  }
  const status: DynamicTurn["status"] =
    row.status === "settled"
      ? "settled"
      : Object.values(tables.interactions).some((item) => item.status === "open")
        ? "paused"
        : "running";
  return { id, status, input };
}

async function dispatchHookLine(
  state: RunnerState,
  line: HookLine,
  linePosition: number,
  duringTurn: boolean,
): Promise<number> {
  if (state.abortSignal.aborted) return linePosition;
  foldLine(state.tables, line as StoredLine, linePosition, { retention: "operational", previews: state.previews });
  let nextLine = linePosition + 1;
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
        if (hook.definition.events[key] !== undefined) invocations.push({ hook, key, event: fact, position });
      }
      for (const hook of state.hooks) {
        if (hook.definition.events["*"] !== undefined) invocations.push({ hook, key: "*", event: fact, position });
      }
    }
  }

  for (const { hook, key, event, position } of invocations) {
    if (state.abortSignal.aborted) return nextLine;
    const handler = hook.definition.events[key] as
      | ((event: EveEvent, ctx: HookContext) => void | Promise<void>)
      | undefined;
    if (handler === undefined) continue;

    const hookId = `hook:${hook.slug}`;
    const memoScope = `${hookId}#${key}`;
    const idempotencyKey = `${state.sessionId}:${hookId}:${position.line}.${position.index}:${key}`;
    const memos = dynamicMemos(state.sessionId, HOOK_MEMO_REVISION, state.memos, state.abortSignal);
    let settled = false;
    const requestedCancels: { readonly reason?: string }[] = [];
    const requestedEnds: HookEndRequest[] = [];
    const requestedContinuations: HookContinuation[] = [];
    const requestedData: { readonly entry: HookEmittedData; readonly bytes: number }[] = [];
    let requestedDataBytes = 0;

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

    const emitData = (kind: string, value: JsonValue, options?: EmitDataOptions): void => {
      assertOpen("emitData");
      if (event.type === "session.ended") return;
      if (typeof kind !== "string" || kind.length === 0) {
        throw new TypeError(`Hook "${hook.logicalPath}" called ctx.emitData() with an empty kind.`);
      }
      if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
        throw new TypeError(`Hook "${hook.logicalPath}" called ctx.emitData() with invalid options.`);
      }
      if (options?.id !== undefined && (typeof options.id !== "string" || options.id.length === 0)) {
        throw new TypeError(`Hook "${hook.logicalPath}" called ctx.emitData() with an empty id.`);
      }
      if (options?.scope !== undefined && options.scope !== "session" && options.scope !== "turn") {
        throw new TypeError(
          `Hook "${hook.logicalPath}" called ctx.emitData() with invalid scope "${String(options.scope)}". Expected "session" or "turn".`,
        );
      }
      const copy = plainJson(value, `Hook "${hook.logicalPath}" ctx.emitData("${kind}") value`) as JsonValue;
      const resolvedScope = resolveEmittedScope(event, state.turn?.id, options?.scope, hook.logicalPath);
      const entry: HookEmittedData = {
        kind,
        ...(options?.id !== undefined && { id: options.id }),
        value: copy,
        ...(resolvedScope !== undefined && { scope: resolvedScope }),
      };
      const bytes = emittedDataSize(entry);
      if (bytes > HOOK_DATA_ITEM_MAX_BYTES) {
        throw new Error(
          `Hook "${hook.logicalPath}" ctx.emitData("${kind}") exceeds its ${HOOK_DATA_ITEM_MAX_BYTES / 1024} KiB item limit.`,
        );
      }
      if (state.emittedData.length + requestedData.length + 1 > HOOK_DATA_MAX_ITEMS) {
        throw new Error(
          `Hook "${hook.logicalPath}" ctx.emitData("${kind}") exceeds the ${HOOK_DATA_MAX_ITEMS}-item limit for one hook run.`,
        );
      }
      if (state.emittedDataBytes + requestedDataBytes + bytes > HOOK_DATA_MAX_BYTES) {
        throw new Error(
          `Hook "${hook.logicalPath}" ctx.emitData("${kind}") exceeds the ${HOOK_DATA_MAX_BYTES / 1024} KiB total limit for one hook run.`,
        );
      }
      requestedData.push({ entry, bytes });
      requestedDataBytes += bytes;
    };

    const continueTurn = (message: MessageContent, options: HookContinueOptions = {}): HookContinueResult => {
      assertOpen("continue");
      const text = textOf(message).trim();
      if (text === "") throw new TypeError(`Hook "${hook.logicalPath}" called ctx.continue() without a message.`);
      if (event.type !== "turn.settled") return { queued: false, reason: "not-settled" };
      const settledTurn = event.data as TurnSettledData;
      const cancelledHere = settledTurn.outcome === "cancelled" && state.cancelledByHook === hook.slug;
      if (settledTurn.outcome !== "completed" && !cancelledHere) return { queued: false, reason: "not-completed" };
      const existing = [...state.continuations, ...requestedContinuations];
      if (existing.some((entry) => entry.slug === hook.slug)) return { queued: false, reason: "already-queued" };
      if (existing.length > 0 && !sameCaller(existing[0]!.auth, options.auth, state.auth.current)) {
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
      memo: memos.memo(memoScope),
      getSandbox: async () => {
        assertOpen("getSandbox");
        if (!hook.extension || !state.getSandbox) throw new Error("Only extension opening hooks can access a configured sandbox.");
        return state.getSandbox();
      },
      cancel,
      end,
      emitData,
    };
    const ctx = (HOOK_CONTINUE_KEYS[key] ? { ...baseCtx, continue: continueTurn } : baseCtx) as HookContext;

    try {
      await handler(event, ctx);
      settled = true;
      if (state.abortSignal.aborted) return nextLine;
      // Apply queued commands only after the handler succeeds without throwing.
      if (requestedEnds.length > 0 && state.end === undefined) {
        state.end = requestedEnds[0];
        if (duringTurn && state.turn !== null && event.type !== "turn.settled") {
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
          await state.onAction?.({
            type: "cancel",
            turnId: state.turn.id,
            hook: hook.slug,
            ...(first.reason !== undefined && { reason: first.reason }),
          });
        }
      }
      if (requestedContinuations.length > 0) state.continuations.push(...requestedContinuations);
      if (requestedData.length > 0) {
        const facts: EveEvent[] = [];
        for (const { entry, bytes } of requestedData) {
          state.emittedData.push(entry);
          state.emittedDataBytes += bytes;
          facts.push({
            type: "data.emitted",
            ...(entry.scope !== undefined && { scope: entry.scope }),
            data: {
              kind: entry.kind,
              ...(entry.id !== undefined && { id: entry.id }),
              value: entry.value,
            },
          });
        }
        foldLine(
          state.tables,
          { at: now.toISOString(), facts } as StoredLine,
          nextLine,
          { retention: "operational" },
        );
        nextLine += 1;
      }
    } catch (error) {
      settled = true;
      if (state.abortSignal.aborted) return nextLine;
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
      // Preserve prior memo entries across events so handlers on later facts keep earlier lookups.
      const used = memos.forSource(memoScope);
      if (Object.keys(used).length > 0) {
        state.memos = { revision: HOOK_MEMO_REVISION, entries: { ...state.memos.entries, ...used } };
      }
      memos.close();
    }
  }
  return nextLine;
}

const restoreMemoBank = (saved: DynamicMemoBank | undefined): DynamicMemoBank => ({
  revision: HOOK_MEMO_REVISION,
  entries: saved?.revision === HOOK_MEMO_REVISION ? { ...saved.entries } : {},
});

export async function runHookLinesSegment(
  hooks: readonly LoadedHook[],
  sessionId: string,
  channel: DynamicChannel | null,
  input: HookLinesInput,
  abortSignal: AbortSignal,
  getSandbox?: RunnerState["getSandbox"],
): Promise<HookLinesResult> {
  const tables = restoreTables(input.cursor.tables);
  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId,
    turn: input.kind === "opening" ? { id: input.turnId, sequence: input.sequence } : null,
    auth: input.auth,
    channel,
    parent: input.parent,
    tables,
    previews: emptyPreviews(),
    memos: restoreMemoBank(input.cursor.memos),
    abortSignal,
    getSandbox,
    allowTurnErrors: input.kind === "opening",
    continuations: [],
    emittedData: [],
    emittedDataBytes: 0,
  };

  let linePos = input.cursor.line;
  let offset = input.cursor.offset;
  let sessionStarted = input.cursor.sessionStarted === true;
  let cleared = input.cursor.cleared === true;
  let turns = input.cursor.turns;
  const at = new Date(input.now).toISOString();

  let lines: HookLine[];
  if (input.kind === "opening") {
    const lineTranslator = createHookLineTranslator({
      agent: input.agent,
      sessionId,
      turnId: input.turnId,
      turns: input.cursor.turns,
      model: input.model,
      channel,
      auth: input.auth,
      parent: input.parent,
      tables,
      sessionStarted,
      cleared,
    });
    lines = lineTranslator.openingLinesForDeliveries(input.deliveries, input.now);
    const st = lineTranslator.state();
    sessionStarted = st.sessionStarted;
    cleared = st.cleared;
    turns = st.turns;
    offset = input.afterOffset;
  } else if (input.kind === "clear") {
    const alreadyAdmitted = tables.deliveries[input.changeId] !== undefined;
    lines = [
      {
        at,
        facts: [
          ...(!alreadyAdmitted ? [{ type: "delivery.admitted" as const, data: { deliveryId: input.changeId, source: { control: "clear" as const } } }] : []),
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
    cleared = true;
    offset = input.afterOffset;
  } else {
    lines = [{
      at,
      facts: [{
        type: "session.ended",
        data: {
          outcome: input.outcome,
          ...(input.cause !== undefined && { cause: input.cause }),
          ...(input.error !== undefined && { error: input.error }),
        },
      }],
    }];
  }

  for (const line of lines) {
    if (abortSignal.aborted) break;
    linePos = await dispatchHookLine(runner, line, linePos, input.kind === "opening");
  }

  return {
    cursor: compactCursor({
      offset,
      line: linePos,
      turns,
      events: input.cursor.events,
      ...(sessionStarted && { sessionStarted: true as const }),
      ...(cleared && { cleared: true as const }),
      tables: plainJsonCopy(tables),
      memos: runner.memos,
    }),
    ...(runner.emittedData.length > 0 && { emittedData: runner.emittedData }),
    ...(runner.cancel !== undefined && { cancel: runner.cancel }),
    ...(runner.end !== undefined && { end: runner.end }),
    ...(runner.error !== undefined && { error: { hook: runner.error.hook, message: runner.error.message } }),
  };
}

export async function runTurnHooksSegment(
  hooks: readonly LoadedHook[],
  sessionId: string,
  channel: DynamicChannel | null,
  input: HookTurnInput,
  items: AsyncIterable<StreamItem>,
  options: {
    readonly abortSignal: AbortSignal;
    readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
    readonly checkpoint?: (state: HookCheckpoint, streaming: boolean) => unknown;
    readonly prior?: HookCheckpoint;
  },
): Promise<HookTurnResult> {
  const baseCursor = options.prior?.cursor ?? input.cursor;
  const tables = restoreTables(baseCursor.tables);
  const previews = restorePreviews(baseCursor.previews);
  let linePos = baseCursor.line;

  const priorData = [...(options.prior?.emittedData ?? [])];
  const runner: RunnerState = {
    hooks,
    agent: input.agent,
    sessionId,
    turn: { id: input.turnId, sequence: input.sequence },
    auth: input.auth,
    channel,
    parent: input.parent,
    tables,
    previews,
    memos: restoreMemoBank(baseCursor.memos),
    abortSignal: options.abortSignal,
    onAction: options.onAction,
    allowTurnErrors: true,
    cancel: options.prior?.cancel,
    end: options.prior?.end,
    continuations: [...(options.prior?.continuations ?? [])],
    emittedData: priorData,
    emittedDataBytes: priorData.reduce((sum, entry) => sum + emittedDataSize(entry), 0),
    error: options.prior?.error,
  };

  const lineTranslator = createHookLineTranslator({
    agent: input.agent,
    sessionId,
    turnId: input.turnId,
    turns: baseCursor.turns,
    model: input.model,
    channel,
    auth: input.auth,
    parent: input.parent,
    tables,
    sessionStarted: baseCursor.sessionStarted === true,
    cleared: baseCursor.cleared === true,
    deliveries: input.deliveries,
    onHookCancel: (slug) => {
      runner.cancelledByHook = slug;
    },
  });

  const snapshotCursor = (offset: number, includePreviews: boolean) => {
    const st = lineTranslator.state();
    return compactCursor({
      offset,
      line: linePos,
      turns: st.turns,
      events: baseCursor.events,
      ...(st.sessionStarted && { sessionStarted: true as const }),
      ...(st.cleared && { cleared: true as const }),
      tables: plainJsonCopy(tables),
      ...(includePreviews && { previews: plainJsonCopy(previews) }),
      memos: runner.memos,
    });
  };

  let offset = baseCursor.offset;
  let ended = false;
  for await (const item of items) {
    if (options.abortSignal.aborted) break;
    const result = lineTranslator.translateItem(item);
    for (const line of result.lines) {
      if (options.abortSignal.aborted) break;
      linePos = await dispatchHookLine(runner, line, linePos, true);
    }
    if (options.abortSignal.aborted) break;
    offset = item.offset + 1;
    ended = result.ended;
    await options.checkpoint?.({
      cursor: snapshotCursor(offset, !ended),
      ...(runner.cancel !== undefined && { cancel: runner.cancel }),
      ...(runner.end !== undefined && { end: runner.end }),
      continuations: runner.continuations,
      ...(runner.emittedData.length > 0 && { emittedData: runner.emittedData }),
      ...(runner.error !== undefined && { error: runner.error }),
    }, item.topic === MODEL_TOPIC);
    if (ended) break;
  }

  if (options.abortSignal.aborted) {
    throw options.abortSignal.reason instanceof Error
      ? options.abortSignal.reason
      : new Error("Hook stream aborted.");
  }
  if (!ended) {
    throw new Error("Hook stream ended before the turn settled.");
  }

  return {
    cursor: snapshotCursor(offset, false),
    continuations: runner.end !== undefined ? [] : runner.continuations,
    ...(runner.emittedData.length > 0 && { emittedData: runner.emittedData }),
    ...(runner.cancel !== undefined && { cancel: runner.cancel }),
    ...(runner.end !== undefined && { end: runner.end }),
    ...(runner.error !== undefined && { error: runner.error }),
  };
}
