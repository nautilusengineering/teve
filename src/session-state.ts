import type { JSONValue } from "ai";
import { utf8Length } from "./shared.js";

type StateSlot = readonly [version: number, value: JSONValue];
export type StateSnapshot = Readonly<Record<string, StateSlot>>;

export interface StateChange {
  readonly read: Readonly<Record<string, number>>;
  readonly write: Readonly<Record<string, JSONValue>>;
  readonly initialize?: true;
}

export interface StateReadResult {
  readonly teveStateRead: string;
  readonly output: unknown;
  readonly stateChange?: StateChange;
}

export function stateReadResult(result: unknown, runId: string, operation: number): result is StateReadResult {
  return typeof result === "object" && result !== null && "teveStateRead" in result &&
    result.teveStateRead === `${runId}:${operation}` && Object.hasOwn(result, "output");
}

export interface StateCommit {
  readonly operation: number;
  readonly part: number;
  readonly change: StateChange;
}

export type StateCommitResult =
  | { status: "committed" | "stale"; slots: StateSnapshot; through?: number }
  | { status: "closed" }
  | { status: "rejected"; message: string };

export const STATE_COMMIT_UPDATE = "teve.state.commit.v1";
export const STATE_MAX_REBASES = 24;
export const STATE_MAX_ACTIVE_OPERATIONS = 256;
export const STATE_TOOL_FAILURE = "TeveToolFailureWithState";
export const SESSION_STATE_MAX_SLOTS = 64;
export const SESSION_STATE_MAX_BYTES = 64 * 1024;

export const reservedStatePrefix = (name: string): string | undefined =>
  ["teve.", "teve:mount."].find((prefix) => name.startsWith(prefix));

function checkStateBudget(state: StateSnapshot): void {
  if (Object.keys(state).length > SESSION_STATE_MAX_SLOTS ||
      utf8Length(JSON.stringify(state)) > SESSION_STATE_MAX_BYTES) {
    throw new Error("Session state is limited to 64 slots and 64 KiB of JSON.");
  }
}

export class SessionState {
  constructor(private state: StateSnapshot = {}) {}

  snapshot(): StateSnapshot {
    return this.state;
  }

  get(name: string): JSONValue | undefined {
    return Object.hasOwn(this.state, name) ? JSON.parse(JSON.stringify(this.state[name]![1])) as JSONValue : undefined;
  }

  set(name: string, value: JSONValue): void {
    const version = Object.hasOwn(this.state, name) ? this.state[name]![0] : 0;
    const copy = JSON.parse(JSON.stringify(value)) as JSONValue;
    this.commit({ read: { [name]: version }, write: { [name]: copy } });
  }

  commitAuthored(change?: StateChange): void {
    if (change !== undefined && Object.keys(change.write).some((name) =>
      reservedStatePrefix(name) !== undefined || !Object.hasOwn(change.read, name)
    )) {
      throw new Error("Invalid authored session state change.");
    }
    if (change?.initialize === true) {
      const write = Object.fromEntries(Object.entries(change.write).filter(([name]) => !Object.hasOwn(this.state, name)));
      this.commit({ read: Object.fromEntries(Object.keys(write).map((name) => [name, 0])), write });
    } else this.commit(change);
  }

  select(names: readonly string[]): StateSnapshot {
    return Object.fromEntries(names.flatMap((name) => Object.hasOwn(this.state, name) ? [[name, this.state[name]!]] : []));
  }

  tryCommit(change: StateChange): StateCommitResult {
    const names = Object.keys(change.write);
    const stale = names.filter((name) =>
      (Object.hasOwn(this.state, name) ? this.state[name]![0] : 0) !== change.read[name],
    );
    if (stale.length > 0) return { status: "stale", slots: this.select(stale) };
    this.commitAuthored(change);
    return { status: "committed", slots: this.select(names) };
  }

  commitPart(operation: { through: number }, { part, change }: StateCommit): StateCommitResult {
    if (!Number.isSafeInteger(part) || part < 0 || change.initialize === true) {
      return { status: "rejected", message: "Invalid session state commit." };
    }
    const checkpoint = part > 0 && part < Number.MAX_SAFE_INTEGER;
    if (part <= operation.through) {
      return {
        status: "committed", through: operation.through,
        slots: checkpoint ? this.state : this.select(Object.keys(change.write)),
      };
    }
    const result = this.tryCommit(change);
    if (result.status !== "committed") return result;
    operation.through = part;
    return checkpoint ? { status: "committed", slots: this.state } : result;
  }

  private commit(change?: StateChange): void {
    if (change === undefined) return;
    const writes = Object.entries(change.write);
    if (writes.length === 0) return;
    for (const [name, version] of Object.entries(change.read)) {
      const current = Object.hasOwn(this.state, name) ? this.state[name]![0] : 0;
      if (current !== version) {
        throw new Error("Session state conflict: another operation changed a slot this operation read. The operation may already have performed external work.");
      }
    }
    const next = Object.fromEntries([
      ...Object.entries(this.state),
      ...writes.map(([name, value]) => [name, [(change.read[name] ?? 0) + 1, value] as const] as const),
    ]);
    checkStateBudget(next);
    this.state = next;
  }
}
