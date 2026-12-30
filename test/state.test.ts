import { expect, test } from "vitest";
import { ActivityState } from "../src/activity-state.js";
import { defineState } from "../src/context.js";
import { SessionState, SESSION_STATE_MAX_SLOTS } from "../src/session-state.js";

test("module-scope handles initialize lazily in an active context and reserve framework prefixes", () => {
  let initializations = 0;
  const first = defineState("__proto__", () => ({ count: ++initializations }));
  const second = defineState("__proto__", () => ({ count: 0 }));
  expect(() => first.get()).toThrow(/No active teve context/);
  expect(() => first.update((value) => value)).toThrow(/No active teve context/);
  expect(() => defineState("teve.internal", () => null)).toThrow(/reserved/);
  expect(() => defineState("teve:mount.v1:x:y", () => null)).toThrow(/reserved/);
  expect(initializations).toBe(0);
  const activity = new ActivityState({});
  activity.run(() => {
    first.get().count += 1;
    second.update(({ count }) => ({ count: count + 3 }));
    expect(first.get()).toEqual({ count: 5 });
  });
  expect(initializations).toBe(1);
  const session = new SessionState();
  session.commitAuthored(activity.change());
  expect(session.get("__proto__")).toEqual({ count: 5 });
});

test("state rejects UTF-8 byte and slot overflows without applying any writes", () => {
  const state = new SessionState();
  for (let i = 0; i < SESSION_STATE_MAX_SLOTS - 1; i++) state.set(`teve.test.${i}`, i);
  const activity = new ActivityState(state.snapshot());
  activity.run(() => {
    defineState("first", () => 0).update((x) => x + 1);
    defineState("second", () => 0).update((x) => x + 1);
  });
  expect(() => activity.change()).toThrow(/64 slots/);
  expect(state.get("first")).toBeUndefined();
  expect(() => state.set("teve.bytes", "🫧".repeat(16_384))).toThrow(/64 KiB/);
  expect(state.get("teve.bytes")).toBeUndefined();
});

test("stale reads reject all writes and heartbeat checkpoints resume against the original snapshot", () => {
  const shared = defineState("shared", () => 0);
  const result = defineState("result", () => 0);
  const state = new SessionState();
  state.set("shared", 1);
  const base = state.snapshot();
  const activity = new ActivityState(base);
  activity.run(() => result.update(() => shared.get() + 1));
  const resumed = new ActivityState(base, activity.change());
  resumed.run(() => result.update((n) => n + 1));
  expect(resumed.change()?.write).toEqual({ result: 3 });
  state.set("shared", 9);
  expect(() => state.commitAuthored(resumed.change())).toThrow(/Session state conflict/);
  expect(state.get("result")).toBeUndefined();
});
