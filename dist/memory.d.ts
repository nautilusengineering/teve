import type { ModelMessage } from "ai";
import type { ToolDefinition } from "./define.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
/** A scope: one string, a tuple of strings, or null for no memory in this operation. */
export type MemoryScopeValue = string | readonly string[] | null;
/** What a slot's `scope` and `namespace` functions read. All of it comes from the session, never from the model. */
export interface MemoryScopeContext {
    agent: string;
    session: {
        id: string;
        auth: {
            current: SessionAuthContext | null;
        };
    };
    channel: {
        name: string;
    } | null;
}
type Resolver<T> = T | ((ctx: MemoryScopeContext) => T | Promise<T>);
/** The resolved scope of one operation. Partition every read and write by `key`. */
export interface MemoryScope {
    /** An opaque, versioned digest of the namespace and the scope. */
    key: string;
    namespace: string;
    value: string | readonly string[];
}
export interface MemoryOperationContext {
    memory: {
        scope: MemoryScope;
        slot: string;
    };
    /**
     * The conversation of this phase. teve gives `turn.started` and `turn.completed` the messages of
     * the turn alone, and `compaction.requested` the whole conversation that the compaction rewrites.
     */
    messages: ModelMessage[];
    /** The same on every attempt of the operation. Use it as an idempotency key. */
    operationId: string;
    abortSignal: AbortSignal;
    session: {
        id: string;
        auth: {
            current: SessionAuthContext | null;
        };
    };
    /** The turn of the operation. Null for a compaction between turns. */
    turn: {
        id: string;
        sequence: number;
        input: ModelMessage[];
    } | null;
    compaction?: {
        modelId: string;
        usageInputTokens: number | null;
    };
}
export interface MemoryToolsContext {
    memory: {
        scope: MemoryScope;
        slot: string;
    };
    session: {
        id: string;
        auth: {
            current: SessionAuthContext | null;
        };
    };
    channel: {
        name: string;
    } | null;
    abortSignal: AbortSignal;
}
/** A message that a recall puts in the model's context. A message with an `id` replaces one with the same `id`. */
export interface RecalledMessage {
    id?: string;
    content: string;
}
export type MemoryRecallResult = {
    messages: RecalledMessage[];
} | null | undefined;
export interface MemoryProvider {
    recall: {
        "turn.started"(ctx: MemoryOperationContext): MemoryRecallResult | Promise<MemoryRecallResult>;
    };
    capture?: {
        "turn.completed"?(ctx: MemoryOperationContext): void | Promise<void>;
        "compaction.requested"?(ctx: MemoryOperationContext): void | Promise<void>;
    };
    /** The model sees each tool as `<slot>__<key>`. A tool keeps the scope that it was made with. */
    tools?(ctx: MemoryToolsContext): Record<string, ToolDefinition> | null | Promise<Record<string, ToolDefinition> | null>;
}
export interface MemoryDefinition {
    description?: string;
    provider: MemoryProvider;
    scope: Resolver<MemoryScopeValue>;
    /** The domain that the scope lives in. Defaults to the slot's name, so two slots never share memory. */
    namespace?: Resolver<string | null>;
}
export declare const defineMemory: (definition: MemoryDefinition) => MemoryDefinition;
export declare const defineMemoryProvider: (provider: MemoryProvider) => MemoryProvider;
export type MemoryCapturePhase = "turn.completed" | "compaction.requested";
export interface MemorySlotManifest {
    slot: string;
    capture: MemoryCapturePhase[];
}
export declare function readMemory(logicalPath: string, slot: string, value: unknown): MemoryDefinition;
export declare function memorySlotManifest(slot: string, definition: MemoryDefinition): MemorySlotManifest;
export declare function resolveMemoryScope(slot: string, definition: MemoryDefinition, ctx: MemoryScopeContext): Promise<MemoryScope | null>;
export declare const memoryOperationId: (sessionId: string, turnId: string | null, phase: string, slot: string, step?: number) => string;
export declare function readRecall(slot: string, result: unknown): RecalledMessage[];
export declare const memoryToolName: (slot: string, key: string) => string;
export declare function qualifyMemoryTools(slot: string, definition: MemoryDefinition, tools: Record<string, ToolDefinition> | null | undefined): [string, ToolDefinition][];
export declare const recalledMessage: (slot: string, recalled: RecalledMessage[]) => ModelMessage;
export {};
