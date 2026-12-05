import type { MemoryScopeContext, MemoryScopeValue, RecalledMessage } from "../memory.js";

export type {
  MemoryCaptureHandler,
  MemoryCompactionRequestedContext,
  MemoryDefinition,
  MemoryOperationContext,
  MemoryProvider,
  MemoryRecallHandler,
  MemoryRecallResult,
  MemoryScope,
  MemoryScopeContext,
  MemoryScopeValue,
  MemoryToolSet,
  MemoryToolsContext,
  MemoryTurnCompletedContext,
  MemoryTurnContext,
  MemoryTurnStartedContext,
  RecalledMessage,
} from "../memory.js";
export { defineMemory, defineMemoryProvider } from "../memory.js";

/** eve's name for `RecalledMessage`. */
export type MemoryRecallMessage = RecalledMessage;

/** eve's name for `MemoryScopeValue`: what a scope function returns. */
export type MemoryScopeResolverResult = MemoryScopeValue;

/** eve's name for a slot's `scope`: a fixed value, or a function that resolves one from the session. */
export type MemoryScopeDefinition =
  | MemoryScopeValue
  | ((context: MemoryScopeContext) => MemoryScopeValue | Promise<MemoryScopeValue>);
