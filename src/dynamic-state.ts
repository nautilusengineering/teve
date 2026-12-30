import type { JSONValue } from "ai";
import { utf8Length } from "./shared.js";
import type { AgentManifest, DynamicMemoBank, DynamicStepDelta, DynamicStepSettings } from "./types.js";

export const DYNAMIC_FRAME_BYTES = 1024 * 1024;
export const DYNAMIC_RESULT_BYTES = 512 * 1024;
export const DYNAMIC_CARRY_BYTES = 1536 * 1024;
export const DYNAMIC_TURN_BYTES = 8 * 1024 * 1024;
export const DYNAMIC_RUN_BYTES = 40 * 1024 * 1024;

/** Trim only the state that dynamic definitions add to continue-as-new. */
export function carriedDynamicMemos(
  bank: DynamicMemoBank | undefined,
  limit = DYNAMIC_CARRY_BYTES,
): DynamicMemoBank | undefined {
  if (bank === undefined) return undefined;
  let bytes = utf8Length(JSON.stringify(bank));
  if (bytes <= limit) return bank;
  const entries = { ...bank.entries };
  let remaining = Object.keys(entries).length;
  for (const [key, value] of Object.entries(bank.entries)) {
    bytes -= utf8Length(JSON.stringify(key)) + utf8Length(JSON.stringify(value)) + 2;
    delete entries[key];
    if (--remaining === 0) break;
    if (bytes <= limit) return { revision: bank.revision, entries };
  }
  return undefined;
}

export const DYNAMIC_SNAPSHOT_PAGED = "teve.dynamic.snapshot.paged";
export const DYNAMIC_SNAPSHOT_LIMIT = "The dynamic step snapshot exceeds its 1 MiB limit.";

export interface DynamicPageCursor {
  index: number;
  offset: number;
}

export interface DynamicPage {
  json: string;
  next?: DynamicPageCursor;
}

export function dynamicPage(values: readonly unknown[], cursor: DynamicPageCursor = { index: 0, offset: 0 }): DynamicPage {
  let { index, offset } = cursor;
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Invalid dynamic snapshot cursor.");
  }
  // JSON can encode a UTF-16 code unit as six ASCII bytes. Leave room for the cursor and envelope.
  const limit = Math.floor((DYNAMIC_FRAME_BYTES - 256) / 6);
  const chunks: string[] = [];
  let remaining = limit;
  while (index < values.length && remaining > 0) {
    const item = (index === 0 ? "" : ",") + JSON.stringify(values[index]);
    if (offset > item.length) throw new Error("Invalid dynamic snapshot cursor.");
    const chunk = item.slice(offset, offset + remaining);
    chunks.push(chunk);
    remaining -= chunk.length;
    offset += chunk.length;
    if (offset === item.length) {
      index++;
      offset = 0;
    }
  }
  return { json: chunks.join(""), ...(index < values.length && { next: { index, offset } }) };
}

const settings = [
  "model", "modelCredential", "instructions", "systemBlocks", "userInstructions", "sandbox", "reasoning", "maxOutputTokens", "inlineToolAuth",
  "compaction", "modelProfile", "experimentalCacheAwareWaits", "providerOptions", "summaryProviderOptions", "approvalTimeoutMs",
] as const satisfies readonly (keyof DynamicStepSettings)[];

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function stepDelta(previous: AgentManifest, next: AgentManifest): DynamicStepDelta {
  const changed = settings.filter((key) => !equal(previous[key], next[key]));
  const set = changed.filter((key) => next[key] !== undefined);
  const clear = changed.filter((key) => next[key] === undefined);
  const offered = new Map(previous.tools.map((tool) => [tool.name, tool]));
  const nextNames = next.tools.map((tool) => tool.name);
  const names = new Set(nextNames);
  const tools = next.tools.filter((tool) => offered.get(tool.name)?.offering?.version !== tool.offering?.version);
  const remove = [...offered.keys()].filter((name) => !names.has(name));
  const implicitOrder = [...offered.keys()].filter((name) => names.has(name));
  implicitOrder.push(...tools.filter((tool) => !offered.has(tool.name)).map((tool) => tool.name));
  const order = equal(implicitOrder, nextNames) ? undefined : nextNames;

  const revision = next.dynamicDefinitions?.revision;
  const revisionChanged = revision !== previous.dynamicDefinitions?.revision;
  const oldMemos = revisionChanged ? {} : previous.dynamicDefinitions?.memos?.entries ?? {};
  const newMemos = next.dynamicDefinitions?.memos?.entries ?? {};
  const memoSet = Object.entries(newMemos).filter(([key, value]) => !equal(oldMemos[key], value));
  const memoRemove = Object.keys(oldMemos).filter((key) => !Object.hasOwn(newMemos, key));
  const channel = next.dynamicDefinitions?.channel;
  return {
    ...(revisionChanged && { revision }),
    ...(next.tasks?.dynamicModels && !next.tasks.dynamic && !equal(previous.tasks?.targets, next.tasks.targets) && {
      modelTaskTargets: next.tasks.targets,
    }),
    ...(previous.tasks?.dynamic && !equal(previous.tasks.targets, next.tasks?.targets) && {
      taskTargets: next.tasks?.targets ?? [],
    }),
    ...(set.length > 0 && { settings: Object.fromEntries(set.map((key) => [key, next[key]])) }),
    ...(clear.length > 0 && { clearSettings: clear }),
    ...((tools.length > 0 || remove.length > 0 || order !== undefined) && {
      tools: {
        ...(tools.length > 0 && { set: tools }),
        ...(remove.length > 0 && { remove }),
        ...(order !== undefined && { order }),
      },
    }),
    ...((memoSet.length > 0 || memoRemove.length > 0) && {
      memos: {
        ...(memoSet.length > 0 && { set: Object.fromEntries(memoSet) }),
        ...(memoRemove.length > 0 && { remove: memoRemove }),
      },
    }),
    ...(!equal(channel, previous.dynamicDefinitions?.channel) && { channel }),
  };
}

export function applyStepDelta(previous: AgentManifest, snapshotId: string, delta: DynamicStepDelta): AgentManifest {
  const descriptor = previous.dynamicDefinitions;
  if (descriptor === undefined) throw new Error("The preceding offering has no dynamic definitions descriptor.");

  const revision = delta.revision ?? descriptor.revision;
  const next = { ...previous, ...delta.settings };
  if (next.tasks?.dynamicModels && delta.modelTaskTargets) {
    next.tasks = { ...next.tasks, targets: delta.modelTaskTargets };
  }
  if (next.tasks?.dynamic && delta.taskTargets) next.tasks = { ...next.tasks, targets: delta.taskTargets };
  for (const key of delta.clearSettings ?? []) Reflect.deleteProperty(next, key);
  const tools = new Map(previous.tools.map((tool) => [tool.name, tool]));
  for (const tool of delta.tools?.set ?? []) tools.set(tool.name, tool);
  for (const name of delta.tools?.remove ?? []) tools.delete(name);
  next.tools = (delta.tools?.order ?? [...tools.keys()]).map((name) => {
    const tool = tools.get(name);
    if (!tool?.offering) throw new Error(`The dynamic step has no offering for "${name}".`);
    return { ...tool, offering: { ...tool.offering, snapshotId, revision } };
  });

  const entries: Record<string, JSONValue> = {
    ...(revision === descriptor.revision && descriptor.memos?.entries),
    ...delta.memos?.set,
  };
  for (const key of delta.memos?.remove ?? []) delete entries[key];
  next.dynamicDefinitions = {
    ...descriptor,
    revision,
    ...(delta.channel !== undefined && { channel: delta.channel }),
    memos: { revision, entries },
  };
  return next;
}
