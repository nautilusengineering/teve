import { activeActivityState } from "./activity-state.js";
import { reservedStatePrefix } from "./session-state.js";

export interface StateHandle<T> {
  get(): T;
  update(fn: (current: T) => T): void;
}

export function defineState<T>(name: string, initial: () => T): StateHandle<T> {
  const reserved = reservedStatePrefix(name);
  if (reserved !== undefined) {
    throw new Error(`defineState() name "${name}" uses the reserved "${reserved}" prefix. Use an application-owned namespace instead.`);
  }
  return {
    get: () => activeActivityState().get(name, initial),
    update(fn) {
      const state = activeActivityState();
      state.set(name, fn(state.get(name, initial)));
    },
  };
}
