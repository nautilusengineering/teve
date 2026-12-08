// Pure workflow-safe types for agent hooks (no Node built-ins).
import type { JSONValue } from "ai";
import type { DynamicChannel } from "../define.js";
import type { ParentSession } from "../execution/tasks/types.js";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import type { Cause, ErrorInfo } from "../vendor/eve/protocol/session-events/envelope.js";
import type { AuthoringEventType } from "../vendor/eve/protocol/session-events/authoring.js";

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

export const hasOpeningHooks = (manifest: HookManifest | undefined): boolean =>
  manifest !== undefined && manifest.events.some((key) => OPENING_EVENTS.has(key));

export const hasClearHooks = (manifest: HookManifest | undefined): boolean =>
  manifest !== undefined && manifest.events.some((key) => CLEAR_EVENTS.has(key));

export const hasSessionEndHooks = (manifest: HookManifest | undefined): boolean =>
  manifest !== undefined && manifest.events.some((key) => SESSION_END_EVENTS.has(key));

/** Summary of an agent's authored hooks exposed on the workflow manifest. */
export interface HookManifest {
  readonly slugs: readonly string[];
  readonly events: readonly HookEventKey[];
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
  readonly sessionStarted?: true;
  readonly cleared?: true;
  readonly hasClear?: true;
  readonly hasSessionEnd?: true;
  readonly tables?: unknown;
  readonly previews?: unknown;
  readonly memos?: Record<string, Record<string, JSONValue>>;
}

export interface HookMessageMeta {
  readonly id: string;
  readonly text: string;
  readonly auth?: SessionAuthContext | null;
  readonly hook?: string;
  readonly hookSlugs?: readonly string[];
}

export interface HookOpeningInput {
  readonly agent: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly sequence: number;
  readonly now: number;
  readonly cursor: HookCursor;
  readonly messages: readonly HookMessageMeta[];
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly channel: DynamicChannel | null;
  readonly parent?: ParentSession;
  readonly model: string;
  readonly afterOffset: number;
}

export interface HookOpeningResult {
  readonly cursor: HookCursor;
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly error?: { readonly hook: string; readonly message: string };
}

export interface HookTurnInput {
  readonly agent: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly sequence: number;
  readonly cursor: HookCursor;
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly channel: DynamicChannel | null;
  readonly parent?: ParentSession;
  readonly model: string;
  readonly openingHandled?: true;
  readonly messageAuth?: Readonly<Record<string, SessionAuthContext | null>>;
  readonly messageHooks?: Readonly<Record<string, readonly string[]>>;
  readonly cancelledByHook?: string;
}

export interface HookTurnResult {
  readonly cursor: HookCursor;
  readonly continuations: readonly HookContinuation[];
  readonly cancel?: { readonly hook: string; readonly reason?: string };
  readonly end?: HookEndRequest;
  readonly error?: { readonly hook: string; readonly message: string; readonly duringTurn: boolean };
}

export interface HookClearInput {
  readonly agent: string;
  readonly sessionId: string;
  readonly changeId: string;
  readonly now: number;
  readonly cursor: HookCursor;
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly channel: DynamicChannel | null;
  readonly parent?: ParentSession;
  readonly afterOffset: number;
}

export interface HookClearResult {
  readonly cursor: HookCursor;
  readonly end?: HookEndRequest;
}

export interface HookEndInput {
  readonly agent: string;
  readonly sessionId: string;
  readonly now: number;
  readonly cursor: HookCursor;
  readonly outcome: "completed" | "failed";
  readonly cause?: Cause;
  readonly error?: ErrorInfo;
  readonly auth: {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
  };
  readonly channel: DynamicChannel | null;
  readonly parent?: ParentSession;
}
