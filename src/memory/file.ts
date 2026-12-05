import { defineMemoryProvider, type MemoryProvider } from "../memory.js";
import { adapt } from "../sandbox/builtin-tools.js";
import { isEveDevEnvironment } from "../sandbox/shims/environment.js";
import { NO_BACKEND } from "./shims/eve.js";
import { fileMemory as eveFileMemory, type FileMemoryOptions } from "../vendor/eve/public/memory/file/provider.js";

export {
  MemoryDocumentConflictError,
  type MemoryDocument,
  type MemoryDocumentBackend,
  type MemoryDocumentReadInput,
  type MemoryDocumentWriteInput,
} from "../vendor/eve/public/memory/file/backend.js";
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
export function fileMemory(options: FileMemoryOptions = {}): MemoryProvider {
  if (options.backend === undefined && !isEveDevEnvironment()) throw new Error(NO_BACKEND);
  const provider = eveFileMemory(options);
  return defineMemoryProvider({
    recall: provider.recall,
    async tools(context) {
      const tools = await provider.tools(context);
      return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, adapt(tool)]));
    },
  });
}
