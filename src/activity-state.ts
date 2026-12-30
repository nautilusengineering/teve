import type { JSONValue } from "ai";
import { plainJson } from "./dynamic-step.js";
import { contextScopeValue, withContextScopeValue } from "./sandbox/shims/context.js";
import { SessionState, type StateChange, type StateSnapshot } from "./session-state.js";

const ACTIVITY_STATE = Symbol.for("teve.activity-state");
const WORKFLOW_STEP = Symbol.for("teve.workflow-tool-step");

export class ActivityState {
  private readonly values = new Map<string, unknown>();

  constructor(private base: StateSnapshot, prior?: StateChange) {
    if (prior === undefined) return;
    for (const name of Object.keys(prior.read)) {
      const value = Object.hasOwn(prior.write, name) ? prior.write[name] : base[name]?.[1];
      this.values.set(name, structuredClone(value));
    }
  }

  run<T>(fn: () => T): T {
    return withContextScopeValue(ACTIVITY_STATE, this, fn);
  }

  get<T>(name: string, initial: () => T): T {
    if (!this.values.has(name)) {
      const value = Object.hasOwn(this.base, name) ? structuredClone(this.base[name]![1]) : initial();
      this.values.set(name, value);
    }
    return this.values.get(name) as T;
  }

  set(name: string, value: unknown): void {
    this.values.set(name, value);
  }

  change(): StateChange | undefined {
    const read: [string, number][] = [];
    const write: [string, JSONValue][] = [];
    for (const [name, value] of this.values) {
      const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
      const json = plainJson(value, `State "${name}"`);
      read.push([name, base?.[0] ?? 0]);
      if (base === undefined || JSON.stringify(json) !== JSON.stringify(base[1])) write.push([name, json]);
    }
    if (write.length === 0) return undefined;
    const change = { read: Object.fromEntries(read), write: Object.fromEntries(write) };
    new SessionState(this.base).commitAuthored(change);
    return change;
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
  fn: (checkpoint: () => StateChange | undefined) => Promise<T>,
  prior?: StateChange,
): Promise<T & { stateChange?: StateChange }> {
  if (snapshot === undefined) return await fn(() => undefined);
  const state = new ActivityState(snapshot, prior);
  return await state.run(async () => {
    const result = await fn(() => state.change());
    const stateChange = state.change();
    return { ...result, ...(stateChange !== undefined && { stateChange }) };
  });
}
