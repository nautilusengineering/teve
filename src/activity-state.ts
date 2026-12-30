import type { JSONValue } from "ai";
import { ApplicationFailure, Context } from "@temporalio/activity";
import { plainJson } from "./dynamic-step.js";
import { contextScopeValue, withContextScopeValue } from "./sandbox/shims/context.js";
import {
  SESSION_STATE_MAX_BYTES,
  SESSION_STATE_MAX_SLOTS,
  STATE_COMMIT_UPDATE,
  STATE_MAX_REBASES,
  type StateChange,
  type StateCommit,
  type StateCommitResult,
  type StateSnapshot,
} from "./session-state.js";
import { utf8Length } from "./shared.js";

const ACTIVITY_STATE = Symbol.for("teve.activity-state");
const WORKFLOW_STEP = Symbol.for("teve.workflow-tool-step");
const STREAMING_COMMIT_INTERVAL_MS = 5_000;

interface StagedSlot {
  readonly updates: ((current: unknown) => unknown)[];
  version: number;
  value: unknown;
  expected: JSONValue;
  editedDirectly: boolean;
}

function same(a: JSONValue, b: JSONValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function replayUpdaters(updates: StagedSlot["updates"], current: JSONValue): unknown {
  try {
    return updates.reduce((value, fn) => fn(value), structuredClone(current) as unknown);
  } catch (error) {
    throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error));
  }
}

export class ActivityState {
  private readonly slots = new Map<string, StagedSlot>();
  private committedAt = 0;
  private through?: number;

  constructor(private base: StateSnapshot, prior?: StateChange) {
    for (const [name, value] of Object.entries(prior?.write ?? {})) {
      this.ensure(name, () => structuredClone(value));
    }
  }

  run<T>(fn: () => T): T {
    return withContextScopeValue(ACTIVITY_STATE, this, fn);
  }

  private ensure(name: string, initial: () => unknown): StagedSlot {
    const existing = this.slots.get(name);
    if (existing !== undefined) return existing;
    const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
    const value = base === undefined ? initial() : structuredClone(base[1]);
    const expected = plainJson(value, `State "${name}"`);
    const slot = { updates: [], version: base?.[0] ?? 0, value, expected, editedDirectly: false };
    this.slots.set(name, slot);
    return slot;
  }

  get<T>(name: string, initial: () => T): T {
    return this.ensure(name, initial).value as T;
  }

  update<T>(name: string, initial: () => T, fn: (current: T) => T): void {
    const slot = this.ensure(name, initial);
    const before = plainJson(slot.value, `State "${name}"`);
    const next = fn(structuredClone(slot.value) as T);
    const expected = plainJson(next, `State "${name}"`);
    slot.editedDirectly ||= !same(slot.expected, before);
    slot.updates.push(fn as (current: unknown) => unknown);
    slot.value = next;
    slot.expected = expected;
  }

  private change(kind: "all" | "initial" | "mutation"): StateChange | undefined {
    const read: [string, number][] = [];
    const write: [string, JSONValue][] = [];
    for (const [name, slot] of this.slots) {
      const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
      const value = plainJson(slot.value, `State "${name}"`);
      slot.editedDirectly ||= !same(slot.expected, value);
      const mutated = slot.updates.length > 0 || slot.editedDirectly;
      if ((kind === "initial" && (base !== undefined || mutated)) ||
          (kind === "mutation" && !mutated) ||
          (base !== undefined && !mutated)) continue;
      read.push([name, slot.version]);
      write.push([name, value]);
    }
    if (write.length === 0) return undefined;
    const change = { read: Object.fromEntries(read), write: Object.fromEntries(write) };
    if (write.length > SESSION_STATE_MAX_SLOTS || utf8Length(JSON.stringify(change.write)) > SESSION_STATE_MAX_BYTES) {
      throw ApplicationFailure.nonRetryable("Session state is limited to 64 slots and 64 KiB of JSON.");
    }
    return change;
  }

  async checkpoint(
    operation: number, part: number, streaming: boolean,
  ): Promise<{ stateSnapshot: StateSnapshot; stateChange?: StateChange } | undefined> {
    const resuming = this.through === undefined && Context.current().info.attempt > 1;
    if (!streaming || resuming || part <= (this.through ?? -1) ||
        Date.now() - this.committedAt >= STREAMING_COMMIT_INTERVAL_MS) {
      this.committedAt = Date.now();
      await this.finish(operation, part);
    }
    if (this.change("mutation") !== undefined) return undefined;
    return { stateSnapshot: this.base, stateChange: this.initializations() };
  }

  private initializations(): StateChange | undefined {
    const change = this.change("initial");
    return change === undefined ? undefined : { ...change, initialize: true };
  }

  async finish(
    operation?: number, part = 0, safeOutput: (value: unknown) => boolean = () => true,
  ): Promise<StateChange | undefined> {
    const result = operation === undefined ? this.change("all") : this.initializations();
    let change = operation === undefined ? result : this.change("mutation");
    if (!safeOutput(result) || !safeOutput(change)) {
      throw ApplicationFailure.nonRetryable("The tool put a credential in session state. Store data fetched with the credential instead.");
    }
    if (operation === undefined || change === undefined) return result;
    if (part <= (this.through ?? -1)) {
      for (const name of Object.keys(change.write)) this.slots.delete(name);
      return result;
    }
    const context = Context.current();
    const execution = context.info.workflowExecution;
    if (execution === undefined || context.info.isLocal) {
      throw ApplicationFailure.nonRetryable("Session state writes require a remote session activity.");
    }
    const handle = context.client.workflow.getHandle(execution.workflowId, execution.runId);
    const sent = Object.entries(change.write).map(([name, value]) => {
      const slot = this.slots.get(name)!;
      return { name, value, count: slot.updates.length, editedDirectly: slot.editedDirectly };
    });
    for (let retry = 0; retry <= STATE_MAX_REBASES; retry++) {
      context.cancellationSignal.throwIfAborted();
      const reply = await handle.executeUpdate<StateCommitResult, [StateCommit]>(STATE_COMMIT_UPDATE, {
        args: [{ operation, part, change }],
        updateId: `teve.state:${operation}:${part}:${context.info.attempt}:${retry}`,
      });
      if (reply.status === "closed") throw ApplicationFailure.nonRetryable("The session stopped accepting state for this activity.");
      if (reply.status === "rejected") throw ApplicationFailure.nonRetryable(reply.message);
      if (reply.status === "committed") {
        this.through = reply.through ?? part;
        this.base =part > 0 && part < Number.MAX_SAFE_INTEGER ? reply.slots : { ...this.base, ...reply.slots };
        for (const { name, value, count } of sent) {
          const slot = this.slots.get(name)!;
          const local = plainJson(slot.value, `State "${name}"`);
          if (slot.updates.length === count && same(local, value)) {
            this.slots.delete(name);
            continue;
          }
          const [version, committed] = reply.slots[name]!;
          slot.updates.splice(0, count);
          const editedDirectly = !same(slot.expected, local);
          if (editedDirectly && !same(committed, value)) {
            throw ApplicationFailure.nonRetryable("Concurrent state edits must use defineState().update(fn).");
          }
          const next = editedDirectly ? slot.value : this.run(() => replayUpdaters(slot.updates, committed));
          slot.version = version;
          slot.expected = editedDirectly ? committed : plainJson(next, `State "${name}"`);
          slot.value = next;
          slot.editedDirectly = editedDirectly;
        }
        return result;
      }
      if (retry === STATE_MAX_REBASES) break;
      const read: Record<string, number> = { ...change.read };
      const write: Record<string, JSONValue> = { ...change.write };
      for (const { name, count, editedDirectly } of sent) {
        if (!Object.hasOwn(reply.slots, name)) continue;
        if (editedDirectly) {
          throw ApplicationFailure.nonRetryable("Concurrent state edits must use defineState().update(fn).");
        }
        const [version, current] = reply.slots[name]!;
        const updates = this.slots.get(name)!.updates.slice(0, count);
        const value = this.run(() => replayUpdaters(updates, current));
        read[name] = version;
        write[name] = plainJson(value, `State "${name}"`);
      }
      change = { read, write };
      if (utf8Length(JSON.stringify(write)) > SESSION_STATE_MAX_BYTES) {
        throw ApplicationFailure.nonRetryable("Session state is limited to 64 slots and 64 KiB of JSON.");
      }
      if (!safeOutput(change)) {
        throw ApplicationFailure.nonRetryable("The tool put a credential in session state. Store data fetched with the credential instead.");
      }
    }
    throw ApplicationFailure.nonRetryable("Session state is busy. The activity reached its state rebase limit.");
  }
}

export class WorkflowStepStateError extends Error {
  readonly fatal = true;

  constructor() {
    super('defineState() get() and update() are unavailable inside a ctx.step() function. Return the value from the workflow tool and update state in a "call.settled" hook.');
  }
}

export function activeActivityState(): ActivityState {
  if (contextScopeValue(WORKFLOW_STEP) === true) throw new WorkflowStepStateError();
  const state = contextScopeValue<ActivityState>(ACTIVITY_STATE);
  if (state === undefined) throw new Error("No active teve context. Use defineState() from a session tool, hook, channel handler, or dynamic callback.");
  return state;
}

export function withoutWorkflowStepState<T>(fn: () => T): T {
  return withContextScopeValue(WORKFLOW_STEP, true, fn);
}

export async function withActivityState<T extends object>(
  snapshot: StateSnapshot | undefined,
  operation: number | undefined,
  fn: (state?: ActivityState) => Promise<T>,
  prior?: StateChange,
): Promise<T & { stateChange?: StateChange }> {
  if (snapshot === undefined) return await fn();
  const state = new ActivityState(snapshot, prior);
  return await state.run(async () => {
    const result = await fn(state);
    const stateChange = await state.finish(operation, Number.MAX_SAFE_INTEGER);
    return { ...result, ...(stateChange !== undefined && { stateChange }) };
  });
}
