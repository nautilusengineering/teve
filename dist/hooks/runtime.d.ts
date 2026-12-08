import type { DynamicChannel } from "../define.js";
import { type StreamItem } from "../channels/deliver.js";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import type { SessionPreviews, SessionView as Tables } from "../vendor/eve/protocol/session-projection/tables.js";
import { type HookDefinition } from "../vendor/eve/public/definitions/hook.js";
import type { HookActionSignal, HookClearInput, HookClearResult, HookContinuation, HookCursor, HookEndInput, HookEndRequest, HookMessageMeta, HookOpeningInput, HookOpeningResult, HookTurnInput, HookTurnResult } from "./types.js";
/** Validated hook module loaded from `agent/hooks/`. */
export interface LoadedHook {
    readonly slug: string;
    readonly logicalPath: string;
    readonly definition: HookDefinition;
}
export declare function readHook(logicalPath: string, slug: string, value: unknown): LoadedHook;
export type HookLine = StoredLine<EveEvent, EveEvent>;
export interface HookCheckpoint {
    readonly cursor: HookCursor;
    readonly cancelledByHook?: string;
    readonly cancel?: {
        readonly hook: string;
        readonly reason?: string;
    };
    readonly end?: HookEndRequest;
    readonly continuations: readonly HookContinuation[];
    readonly error?: {
        readonly hook: string;
        readonly message: string;
        readonly duringTurn: boolean;
    };
}
/** Restore eve's null-prototype dictionaries after JSON round-tripping through Temporal. */
export declare function restoreTables(saved: unknown): Tables;
export declare function restorePreviews(saved: unknown): SessionPreviews;
/** Bound hook tables and memos so Temporal activity results and Continue-As-New stay well within payload limits. */
export declare function compactCursor(cursor: HookCursor): HookCursor;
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
    readonly parent?: {
        readonly sessionId: string;
        readonly callId: string;
    };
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
export declare function createHookLineTranslator(options: HookTranslatorOptions): {
    openingLinesForMessages: (messages: readonly HookMessageMeta[], atMs: number) => HookLine[];
    translateItem: (item: StreamItem) => {
        lines: HookLine[];
        ended: boolean;
    };
    state: () => {
        sessionStarted: boolean;
        cleared: boolean;
        turns: number;
    };
};
export declare function runOpeningHooksSegment(hooks: readonly LoadedHook[], input: HookOpeningInput, abortSignal: AbortSignal): Promise<HookOpeningResult>;
export declare function runTurnHooksSegment(hooks: readonly LoadedHook[], input: HookTurnInput, items: AsyncIterable<StreamItem>, options: {
    readonly abortSignal: AbortSignal;
    readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
    readonly checkpoint?: (state: HookCheckpoint) => void;
    readonly prior?: HookCheckpoint;
}): Promise<HookTurnResult>;
export declare function runClearHooksSegment(hooks: readonly LoadedHook[], input: HookClearInput, abortSignal: AbortSignal): Promise<HookClearResult>;
export declare function runSessionEndHooksSegment(hooks: readonly LoadedHook[], input: HookEndInput, abortSignal: AbortSignal): Promise<void>;
