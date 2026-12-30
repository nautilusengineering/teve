import type { DynamicChannel } from "../define.js";
import { type StreamItem } from "../channels/deliver.js";
import { type DynamicMemoBank } from "../types.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import type { SessionPreviews, SessionView as Tables } from "../vendor/eve/protocol/session-projection/tables.js";
import { type HookDefinition } from "../vendor/eve/definitions/authoring/hook.js";
import type { RuntimeSandboxSession } from "../vendor/eve/shared/sandbox-session.js";
import type { HookActionSignal, HookAuth, HookContinuation, HookCursor, HookDelivery, HookEmittedData, HookEndRequest, HookLinesInput, HookLinesResult, HookTurnInput, HookTurnResult } from "./types.js";
/** Validated hook module loaded from `agent/hooks/`. */
export interface LoadedHook {
    readonly extension?: true;
    readonly slug: string;
    readonly logicalPath: string;
    readonly definition: HookDefinition;
}
export declare function readHook(logicalPath: string, slug: string, value: unknown): LoadedHook;
export type HookLine = StoredLine<EveEvent, EveEvent>;
export interface HookCheckpoint {
    readonly cursor: HookCursor;
    readonly cancel?: {
        readonly hook: string;
        readonly reason?: string;
    };
    readonly end?: HookEndRequest;
    readonly continuations: readonly HookContinuation[];
    readonly emittedData?: readonly HookEmittedData[];
    readonly error?: {
        readonly hook: string;
        readonly message: string;
        readonly duringTurn: boolean;
    };
}
/** Bound hook tables and memos so Temporal activity results and Continue-As-New stay well within payload limits. */
export declare function compactCursor(cursor: HookCursor): HookCursor;
export interface HookTranslatorOptions {
    readonly agent: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly turns: number;
    readonly model: string;
    readonly channel: DynamicChannel | null;
    readonly auth: HookAuth;
    readonly parent?: {
        readonly sessionId: string;
        readonly callId: string;
    };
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
export declare function createHookLineTranslator(options: HookTranslatorOptions): {
    openingLinesForDeliveries: (deliveries: readonly HookDelivery[], atMs: number) => HookLine[];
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
interface RunnerState {
    readonly hooks: readonly LoadedHook[];
    readonly agent: string;
    readonly sessionId: string;
    readonly turn: {
        readonly id: string;
        readonly sequence: number;
    } | null;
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
    cancel?: {
        readonly hook: string;
        readonly reason?: string;
    };
    end?: HookEndRequest;
    continuations: HookContinuation[];
    emittedData: HookEmittedData[];
    emittedDataBytes: number;
    error?: {
        readonly hook: string;
        readonly message: string;
        readonly duringTurn: boolean;
    };
}
export declare function runHookLinesSegment(hooks: readonly LoadedHook[], sessionId: string, channel: DynamicChannel | null, input: HookLinesInput, abortSignal: AbortSignal, getSandbox?: RunnerState["getSandbox"]): Promise<HookLinesResult>;
export declare function runTurnHooksSegment(hooks: readonly LoadedHook[], sessionId: string, channel: DynamicChannel | null, input: HookTurnInput, items: AsyncIterable<StreamItem>, options: {
    readonly abortSignal: AbortSignal;
    readonly onAction?: (action: HookActionSignal) => Promise<void> | void;
    readonly checkpoint?: (state: HookCheckpoint, streaming: boolean) => unknown;
    readonly prior?: HookCheckpoint;
}): Promise<HookTurnResult>;
export {};
