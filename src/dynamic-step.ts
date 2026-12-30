import { createHash } from "node:crypto";
import type { JSONValue } from "ai";
import type { DynamicContext, StepPreparation } from "./define.js";
import { canonicalJson, utf8Length } from "./shared.js";
import type { DynamicMemoBank, ToolManifest } from "./types.js";

export class DynamicDefinitionError extends Error {}
export class MissingOfferingMemoError extends Error {}

export function checkDynamicDefinition<T>(optedIn: boolean | undefined, check: () => T): T {
  if (!optedIn) return check();
  try {
    return check();
  } catch (error) {
    throw new DynamicDefinitionError(error instanceof Error ? error.message : String(error));
  }
}

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function assertJsonBudget(value: unknown, limit: number, label: string): void {
  if (utf8Length(JSON.stringify(value)) > limit) {
    throw new DynamicDefinitionError(`${label} exceeds its ${limit / 1024} KiB limit.`);
  }
}

function json(value: unknown, label: string, ancestors = new Set<object>()): JSONValue {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return value;
  if (typeof value !== "object" || value === null || ancestors.has(value)) {
    throw new DynamicDefinitionError(`${label} must be plain JSON.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new DynamicDefinitionError(`${label} must be plain JSON.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Array.from(value, (item) => json(item, label, ancestors));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, label, ancestors)]));
  } finally {
    ancestors.delete(value);
  }
}

export function plainJson(value: unknown, label: string): JSONValue {
  return json(value, label);
}

export function dynamicMemos(
  sessionId: string,
  revision: string,
  prior: DynamicMemoBank | undefined | (() => Promise<DynamicMemoBank | undefined>),
  abortSignal: AbortSignal,
  restoring = false,
) {
  let reading: Promise<DynamicMemoBank | undefined> | undefined;
  let priorEntries: Record<string, JSONValue> = {};
  const previousEntries = async () => {
    const bank = typeof prior === "function" ? await (reading ??= prior()) : prior;
    return priorEntries = bank?.revision === revision ? bank.entries : {};
  };
  const entries: Record<string, JSONValue> = {};
  const bySource = new Map<string, Record<string, JSONValue>>();
  const sorted = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
  let closed = false;
  return {
    memo(file: string) {
      const seen = new Set<string>();
      const used: Record<string, JSONValue> = {};
      bySource.set(file, used);
      return async <T>(key: unknown, run: (info: { abortSignal: AbortSignal; idempotencyKey: string }) => T | Promise<T>) => {
        if (closed) throw new DynamicDefinitionError("ctx.memo is only available during definition evaluation.");
        const safe = plainJson(key, "A dynamic memo key");
        assertJsonBudget(safe, 8 * 1024, "A dynamic memo key");
        const canonical = canonicalJson(safe);
        const id = digest(JSON.stringify([file, canonical]));
        if (seen.has(id)) throw new DynamicDefinitionError("A dynamic function used one memo key twice in one run.");
        seen.add(id);
        const previous = await previousEntries();
        let saved = previous[id];
        if (!Object.hasOwn(previous, id)) {
          if (restoring) throw new MissingOfferingMemoError("The recorded offering has no value for a requested memo key.");
          const idempotencyKey = `${sessionId}:${revision}:memo:${id}`;
          saved = plainJson((await run({ abortSignal, idempotencyKey })) ?? null, "A dynamic memo value");
          assertJsonBudget(saved, 128 * 1024, "A dynamic memo value");
        }
        if (closed) throw new DynamicDefinitionError("ctx.memo finished after definition evaluation.");
        assertJsonBudget({ ...entries, [id]: saved }, 256 * 1024, "The dynamic memo bank");
        entries[id] = used[id] = saved as JSONValue;
        return structuredClone(saved) as T;
      };
    },
    finish(): DynamicMemoBank {
      // Keep the original insertion order for values retained from an earlier evaluation.
      const retained = Object.keys(priorEntries).filter((key) => Object.hasOwn(entries, key));
      return { revision, entries: { ...Object.fromEntries(retained.map((key) => [key, entries[key]!])), ...entries } };
    },
    forSource(file: string): Record<string, JSONValue> {
      if (file === "builtin:load_skill") {
        return sorted(Object.assign({}, ...[...bySource].filter(([source]) => /\/skills\/[^/]+$/.test(source)).map(([, values]) => values)));
      }
      return sorted(bySource.get(file) ?? {});
    },
    close() {
      closed = true;
    },
  };
}

export function offeringVersion(
  declaration: Omit<ToolManifest, "offering">,
  source: string,
  memos: unknown,
  sourceDigest: string | undefined,
  skills?: readonly { name: string; description: string; content: string }[],
  executable?: { bundleDigest?: string; policyDigest?: string },
  deferred?: unknown,
): string {
  return digest(JSON.stringify([source, declaration, memos, skills?.map(({ name, description, content }) =>
    [name, description, content]
  ), ...(sourceDigest === undefined ? [] : [sourceDigest]), ...(executable === undefined ? [] : [executable]),
    ...(deferred === undefined ? [] : [deferred])]));
}


export function readStepPreparation(value: StepPreparation | void, tools: readonly string[], replyTool?: string): StepPreparation | undefined {
  if (value === undefined) return undefined;
  const directive = plainJson(value, "prepareStep's result");
  if (directive === null || typeof directive !== "object" || Array.isArray(directive)) {
    throw new DynamicDefinitionError("prepareStep must return an object or undefined.");
  }
  if (Object.keys(directive).some((key) => key !== "appendMessages" && key !== "activeTools" && key !== "toolChoice")) {
    throw new DynamicDefinitionError("prepareStep returned an unknown option.");
  }
  assertJsonBudget(directive, 32 * 1024, "The prepareStep directive");
  const { appendMessages, activeTools, toolChoice } = directive as StepPreparation;
  if (appendMessages !== undefined && (!Array.isArray(appendMessages) || appendMessages.some((message) =>
    message?.role !== "user" || typeof message.content !== "string" || Object.keys(message).length !== 2
  ))) {
    throw new DynamicDefinitionError("prepareStep can append only user messages with text content.");
  }
  const available = new Set(tools);
  if (activeTools !== undefined && (!Array.isArray(activeTools) ||
      activeTools.some((name) => !available.has(name)) || new Set(activeTools).size !== activeTools.length)) {
    throw new DynamicDefinitionError("prepareStep.activeTools must contain distinct offered tool names.");
  }
  const active = new Set(activeTools ?? tools);
  if (toolChoice !== undefined && toolChoice !== "auto" && toolChoice !== "none" && toolChoice !== "required") {
    if (toolChoice?.type !== "tool" || Object.keys(toolChoice).length !== 2 || !active.has(toolChoice.toolName)) {
      throw new DynamicDefinitionError("prepareStep.toolChoice must name an active tool.");
    }
  }
  if (toolChoice === "required" && active.size === 0) {
    throw new DynamicDefinitionError("prepareStep.toolChoice cannot require a tool when no tools are active.");
  }
  if (replyTool !== undefined && (!active.has(replyTool) || toolChoice === "none")) {
    throw new DynamicDefinitionError("prepareStep cannot disable the reply tool of a structured turn.");
  }
  return directive as StepPreparation;
}
