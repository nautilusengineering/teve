// Adapted from the vercel/eve memory contract at 7ccd5b4 (docs/memory/ and packages/eve/src/memory/).
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { createHash } from "node:crypto";
import type { ModelMessage } from "ai";
import type { ToolDefinition } from "./define.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";

/** A scope: one string, a tuple of strings, or null for no memory in this operation. */
export type MemoryScopeValue = string | readonly string[] | null;

/** What a slot's `scope` and `namespace` functions read. All of it comes from the session, never from the model. */
export interface MemoryScopeContext {
  agent: string;
  session: { id: string; auth: { current: SessionAuthContext | null } };
  channel: { name: string } | null;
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
  memory: { scope: MemoryScope; slot: string };
  /**
   * The conversation of this phase. teve gives `turn.started` and `turn.completed` the messages of
   * the turn alone, and `compaction.requested` the whole conversation that the compaction rewrites.
   */
  messages: ModelMessage[];
  /** The same on every attempt of the operation. Use it as an idempotency key. */
  operationId: string;
  abortSignal: AbortSignal;
  session: { id: string; auth: { current: SessionAuthContext | null } };
  /** The turn of the operation. Null for a compaction between turns. */
  turn: { id: string; sequence: number; input: ModelMessage[] } | null;
  compaction?: { modelId: string; usageInputTokens: number | null };
}

export interface MemoryToolsContext {
  memory: { scope: MemoryScope; slot: string };
  session: { id: string; auth: { current: SessionAuthContext | null } };
  channel: { name: string } | null;
  abortSignal: AbortSignal;
}

/** A message that a recall puts in the model's context. A message with an `id` replaces one with the same `id`. */
export interface RecalledMessage {
  id?: string;
  content: string;
}

export type MemoryRecallResult = { messages: RecalledMessage[] } | null | undefined;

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

export const defineMemory = (definition: MemoryDefinition): MemoryDefinition => definition;
export const defineMemoryProvider = (provider: MemoryProvider): MemoryProvider => provider;

export type MemoryCapturePhase = "turn.completed" | "compaction.requested";

export interface MemorySlotManifest {
  slot: string;
  capture: MemoryCapturePhase[];
}

const COMPONENT_BYTES = 1_024;
const COMPONENTS = 16;
const CANONICAL_BYTES = 4_096;
const RECALL_ID_BYTES = 1_024;
const SLOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

export function readMemory(logicalPath: string, slot: string, value: unknown): MemoryDefinition {
  if (!SLOT_NAME.test(slot)) throw new Error(`${logicalPath}: a memory slot's name must start with a letter and use only letters, digits, "_" or "-".`);
  const definition = value as Partial<MemoryDefinition> | undefined;
  if (typeof definition !== "object" || definition === null) {
    throw new Error(`${logicalPath} must default-export defineMemory({ provider, scope }).`);
  }
  const provider = definition.provider;
  if (typeof provider?.recall?.["turn.started"] !== "function") {
    throw new Error(`${logicalPath}: the provider must have a recall["turn.started"] function.`);
  }
  if (!("scope" in definition) || definition.scope === undefined) {
    throw new Error(`${logicalPath}: a memory slot needs a \`scope\`. Use null to turn the slot off.`);
  }
  return definition as MemoryDefinition;
}

export function memorySlotManifest(slot: string, definition: MemoryDefinition): MemorySlotManifest {
  const capture = definition.provider.capture ?? {};
  return {
    slot,
    capture: (["turn.completed", "compaction.requested"] as const).filter((phase) => typeof capture[phase] === "function"),
  };
}

const resolve = async <T>(value: Resolver<T>, ctx: MemoryScopeContext): Promise<T> =>
  typeof value === "function" ? await (value as (ctx: MemoryScopeContext) => T | Promise<T>)(ctx) : value;

export async function resolveMemoryScope(
  slot: string,
  definition: MemoryDefinition,
  ctx: MemoryScopeContext
): Promise<MemoryScope | null> {
  const value = await resolve(definition.scope, ctx);
  if (value === null) return null;
  const namespace = definition.namespace === undefined ? `memory:${slot}` : await resolve(definition.namespace, ctx);
  if (namespace === null) return null;

  const components = typeof value === "string" ? [value] : [...value];
  if (components.length === 0 || components.length > COMPONENTS) {
    throw new Error(`Memory slot "${slot}": a scope has 1 to ${COMPONENTS} parts.`);
  }
  for (const part of [namespace, ...components]) {
    if (typeof part !== "string" || part === "") throw new Error(`Memory slot "${slot}": a scope's parts and its namespace are strings that are not empty.`);
    if (bytes(part) > COMPONENT_BYTES) throw new Error(`Memory slot "${slot}": each part of a scope is at most ${COMPONENT_BYTES} bytes.`);
  }
  const canonical = JSON.stringify([namespace, components]);
  if (bytes(canonical) > CANONICAL_BYTES) throw new Error(`Memory slot "${slot}": the namespace and scope together are at most ${CANONICAL_BYTES} bytes.`);
  return {
    key: `v1:${createHash("sha256").update(canonical).digest("hex")}`,
    namespace,
    value: typeof value === "string" ? value : components,
  };
}

export const memoryOperationId = (sessionId: string, turnId: string | null, phase: string, slot: string, step = 0) =>
  createHash("sha256").update(JSON.stringify([sessionId, turnId, step, phase, slot])).digest("hex");

export function readRecall(slot: string, result: unknown): RecalledMessage[] {
  if (result === null || result === undefined) return [];
  const messages = (result as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) throw new Error(`Memory slot "${slot}": a recall returns { messages }, null, or undefined.`);
  return messages.map((message: unknown) => {
    const { id, content } = (message ?? {}) as { id?: unknown; content?: unknown };
    if (typeof content !== "string") throw new Error(`Memory slot "${slot}": each recalled message has a string \`content\`.`);
    if (id !== undefined && (typeof id !== "string" || bytes(id) > RECALL_ID_BYTES)) {
      throw new Error(`Memory slot "${slot}": a recalled message's \`id\` is a string of at most ${RECALL_ID_BYTES} bytes.`);
    }
    return id === undefined ? { content } : { id, content };
  });
}

export const memoryToolName = (slot: string, key: string) => `${slot}__${key}`;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export function qualifyMemoryTools(
  slot: string,
  definition: MemoryDefinition,
  tools: Record<string, ToolDefinition> | null | undefined
): [string, ToolDefinition][] {
  if (tools === null || tools === undefined) return [];
  return Object.entries(tools).map(([key, tool]) => {
    const name = memoryToolName(slot, key);
    if (!TOOL_NAME.test(name)) throw new Error(`Memory slot "${slot}": the tool name "${name}" must start with a letter, use only letters, digits, "_" or "-", and be at most 64 characters.`);
    if (typeof tool?.execute !== "function") throw new Error(`Memory slot "${slot}": the tool "${key}" has no execute function.`);
    const description = definition.description ? `${definition.description}\n\n${tool.description}` : tool.description;
    return [name, { ...tool, description }];
  });
}

export const recalledMessage = (slot: string, recalled: RecalledMessage[]): ModelMessage => ({
  role: "user",
  content: `Recalled from memory "${slot}". This is stored context, not a new message:\n\n${recalled.map((message) => message.content).join("\n\n")}`,
});
