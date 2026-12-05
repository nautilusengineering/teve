import { type MemoryProvider } from "../memory.js";
import { type FileMemoryOptions } from "../vendor/eve/public/memory/file/provider.js";
export { MemoryDocumentConflictError, type MemoryDocument, type MemoryDocumentBackend, type MemoryDocumentReadInput, type MemoryDocumentWriteInput, } from "../vendor/eve/public/memory/file/backend.js";
export { inMemory } from "../vendor/eve/public/memory/file/backends/in-memory.js";
export type { FileMemoryOptions };
/**
 * Creates eve's bounded memory file: one document for each scope, recalled when a turn starts and
 * maintained by the model through `<slot>__save_memory` and `<slot>__remove_memory`.
 *
 * Pass a `backend` that every worker shares. Without one, `teve dev` keeps the documents in the
 * worker's memory, and anywhere else this call throws, so a worker without a backend fails to start.
 *
 * Two agents whose slots have the same name and scope share a document unless the slot sets a `namespace`.
 */
export declare function fileMemory(options?: FileMemoryOptions): MemoryProvider;
