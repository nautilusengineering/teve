import type { MemoryOperationContext, MemoryRecallResult, MemoryToolsContext } from "../../memory.js";
import type { ToolDefinition } from "../../sandbox/shims/tools.js";
import type { MemoryDocumentBackend } from "../../vendor/eve/public/memory/file/backend.js";
export declare const NO_BACKEND = "fileMemory() requires an explicit backend outside teve dev. Pass fileMemory({ backend }).";
export type { MemoryOperationContext, MemoryRecallResult };
/** The provider that eve's `fileMemory` builds. Its tools are eve tools, which `teve/memory/file` adapts. */
export interface MemoryProvider {
    readonly recall: {
        readonly "turn.started": (context: MemoryOperationContext) => MemoryRecallResult | Promise<MemoryRecallResult>;
    };
    readonly tools: (context: MemoryToolsContext) => Promise<Record<string, ToolDefinition<any, any>>>;
}
export declare const defineMemoryProvider: (provider: MemoryProvider) => MemoryProvider;
/**
 * eve picks Vercel Blob on Vercel. teve has no hosted store, so only `teve dev` gets a default: one
 * in-memory backend for the worker process.
 */
export declare function defaultFileMemoryBackend(): MemoryDocumentBackend;
