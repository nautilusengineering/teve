import type { JSONValue } from "ai";
import { utf8Length } from "./shared.js";

type StateSlot = readonly [version: number, value: JSONValue];
export type StateSnapshot = Readonly<Record<string, StateSlot>>;

export interface StateChange {
  readonly read: Readonly<Record<string, number>>;
  readonly write: Readonly<Record<string, JSONValue>>;
}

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
    this.commit(change);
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
