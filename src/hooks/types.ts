// Pure workflow-safe types for agent hooks (no Node built-ins).
import type { ChannelRecord } from "../channels/deliver.js";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import type { ParentSession } from "../execution/tasks/types.js";
import type { DynamicMemoBank, SandboxPatch, SandboxRecord } from "../types.js";
import type { AuthoringEventType } from "../vendor/eve/protocol/session-events/authoring.js";
import type { Cause, ErrorInfo, JsonValue, Scope } from "../vendor/eve/protocol/session-events/envelope.js";

export const HOOK_ACTION_SIGNAL = "hookAction";

/** Authored hook event keys, including the wildcard subscriber. */
export type HookEventKey = AuthoringEventType | "*";

const OPENING_EVENTS: ReadonlySet<string> = new Set([
  "*",
  "session.started",
  "delivery.admitted",
  "turn.started",
  "delivery.consumed",
]);

const CLEAR_EVENTS: ReadonlySet<string> = new Set([
  "*",
  "delivery.admitted",
  "context.started",
  "context.settled",
  "delivery.settled",
]);

const SESSION_END_EVENTS: ReadonlySet<string> = new Set(["*", "session.ended"]);

export const hasOpeningHooks = (events: readonly HookEventKey[] | undefined): boolean =>
  events !== undefined && events.some((key) => OPENING_EVENTS.has(key));

export const hasClearHooks = (events: readonly HookEventKey[] | undefined): boolean =>
  events !== undefined && events.some((key) => CLEAR_EVENTS.has(key));

export const hasSessionEndHooks = (events: readonly HookEventKey[] | undefined): boolean =>
  events !== undefined && events.some((key) => SESSION_END_EVENTS.has(key));

/** Summary of an agent's authored hooks exposed on the workflow manifest. */
export interface HookManifest {
  readonly slugs: readonly string[];
  readonly sandbox?: true;
  readonly project?: string;
  readonly events: readonly HookEventKey[];
}

export interface HookAuth {
  readonly current: SessionAuthContext | null;
  readonly initiator: SessionAuthContext | null;
}

export interface HookDelivery {
  readonly reply?: true;
  readonly id: string;
  readonly text: string;
  readonly auth: SessionAuthContext | null;
  readonly hookSlugs?: readonly string[];
}

/** One continuation queued by a `turn.settled` or `*` hook via `ctx.continue()`. */
export interface HookContinuation {
  readonly slug: string;
  readonly text: string;
  readonly context?: readonly string[];
  readonly auth?: SessionAuthContext | null;
}

/** Request from a hook's `ctx.end()` to permanently retire the session. */
export interface HookEndRequest {
  readonly hook: string;
  readonly reason?: string;
}

export interface HookEmittedData {
  readonly kind: string;
  readonly id?: string;
  readonly value: JsonValue;
  readonly scope?: Scope;
}

/** Immediate control action sent from a running hook activity to its session workflow. */
export type HookActionSignal =
  | { readonly type: "cancel"; readonly turnId: string; readonly hook: string; readonly reason?: string }
  | { readonly type: "end"; readonly turnId?: string; readonly hook: string; readonly reason?: string }
  | { readonly type: "fail"; readonly turnId: string; readonly hook: string; readonly message: string };

/** Durable cursor carried between turns and across Continue-As-New for hook streams. */
export interface HookCursor {
  readonly offset: number;
  readonly line: number;
  readonly turns: number;
  readonly events: readonly HookEventKey[];
  readonly sessionStarted?: true;
  readonly cleared?: true;
  readonly tables?: unknown;
  readonly previews?: unknown;
  readonly memos?: DynamicMemoBank;
}

export interface HookContextInput {
  readonly agent: string;
  readonly cursor: HookCursor;
  readonly auth: HookAuth;
  readonly channel?: Pick<ChannelRecord, "name" | "state">;
  readonly scheduled?: boolean;
  readonly parent?: ParentSession;
}

export type HookLinesInput = HookContextInput & (
  | {
      readonly kind: "opening";
      readonly sandbox?: Pick<SandboxRecord, "session" | "running"> & { readonly id: string; readonly project?: string };
      readonly turnId: string;
      readonly sequence: number;
      readonly now: number;
      readonly model: string;
      readonly deliveries: readonly HookDelivery[];
      readonly afterOffset: number;
    }
  | {
      readonly kind: "clear";
      readonly changeId: string;
      readonly now: number;
      readonly afterOffset: number;
    }
  | {
      readonly kind: "session.ended";
      readonly now: number;
      readonly outcome: "completed" | "failed";
      readonly cause?: Cause;
      readonly error?: ErrorInfo;
    }
);

export interface HookLinesResult {
  readonly sandbox?: SandboxPatch;
  readonly project?: { key: string; content: string };
  readonly cursor: HookCursor;
  readonly emittedData?: readonly HookEmittedData[];
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly error?: { readonly hook: string; readonly message: string };
}

export interface HookTurnInput extends HookContextInput {
  readonly turnId: string;
  readonly sequence: number;
  readonly model: string;
  readonly deliveries?: readonly HookDelivery[];
}

export interface HookTurnResult {
  readonly cursor: HookCursor;
  readonly continuations: readonly HookContinuation[];
  readonly emittedData?: readonly HookEmittedData[];
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}
