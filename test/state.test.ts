import { Context } from "@temporalio/activity";
import { expect, test, vi } from "vitest";
import { ActivityState } from "../src/activity-state.js";
import { defineState } from "../src/context.js";
import { SessionState, SESSION_STATE_MAX_SLOTS, type StateCommit, type StateCommitResult } from "../src/session-state.js";

test("module-scope handles initialize lazily in an active context and reserve framework prefixes", async () => {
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
  session.commitAuthored(await activity.finish());
  expect(session.get("__proto__")).toEqual({ count: 5 });
});

test("state rejects UTF-8 byte and slot overflows without applying any writes", async () => {
  const state = new SessionState();
  for (let i = 0; i < SESSION_STATE_MAX_SLOTS - 1; i++) state.set(`teve.test.${i}`, i);
  const activity = new ActivityState(state.snapshot());
  activity.run(() => {
    defineState("first", () => 0).update((x) => x + 1);
    defineState("second", () => 0).update((x) => x + 1);
  });
  for (let i = 0; i < SESSION_STATE_MAX_SLOTS; i++) {
    activity.run(() => defineState(`extra.${i}`, () => i).update((n) => n + 1));
  }
  await expect(activity.finish()).rejects.toThrow(/64 slots/);
  expect(state.get("first")).toBeUndefined();
  expect(() => state.set("teve.bytes", "🫧".repeat(16_384))).toThrow(/64 KiB/);
  expect(state.get("teve.bytes")).toBeUndefined();
});

test("a stale read of an unwritten slot does not prevent another slot committing", async () => {
  const shared = defineState("shared", () => 0);
  const result = defineState("result", () => 0);
  const state = new SessionState();
  state.set("shared", 1);
  const base = state.snapshot();
  const activity = new ActivityState(base);
  activity.run(() => result.update(() => shared.get() + 1));
  state.set("shared", 9);
  expect(state.tryCommit((await activity.finish())!)).toMatchObject({ status: "committed" });
  expect(state.get("result")).toBe(2);
});

test("a later updater staged during commit survives rebasing on another writer", async () => {
  const counter = defineState("count", () => 0);
  const owner = new SessionState();
  owner.set("count", 0);
  const activity = new ActivityState(owner.snapshot());
  const waiting = Promise.withResolvers<StateCommitResult>();
  const committed = Promise.withResolvers<void>();
  const executeUpdate = vi.fn(async (_name: string, { args: [request] }: { args: [StateCommit] }) => {
    const result = owner.tryCommit(request.change);
    if (request.part !== 1) return result;
    committed.resolve();
    return await waiting.promise;
  });
  const context = vi.spyOn(Context, "current").mockReturnValue({
    info: { workflowExecution: { workflowId: "session", runId: "run" }, attempt: 1 },
    cancellationSignal: new AbortController().signal,
    client: { workflow: { getHandle: () => ({ executeUpdate }) } },
  } as unknown as Context);
  try {
    activity.run(() => counter.update((value) => value + 1));
    const first = activity.finish(1, 1);
    await committed.promise;
    activity.run(() => counter.update((value) => value + 10));
    waiting.resolve({ status: "committed", slots: owner.snapshot() });
    await first;
    owner.set("count", 100);
    await activity.finish(1, 2);
    expect(owner.get("count")).toBe(110);
  } finally {
    context.mockRestore();
  }
});

test("a retry that resumes before the last commit does not apply the replayed updates twice", async () => {
  vi.useFakeTimers();
  const counter = defineState("count", () => 0);
  const owner = new SessionState();
  const operation = { through: -1 };
  const executeUpdate = vi.fn(async (_name: string, { args: [request] }: { args: [StateCommit] }) =>
    owner.commitPart(operation, request));
  const info = { workflowExecution: { workflowId: "session", runId: "run" }, attempt: 1 };
  const context = vi.spyOn(Context, "current").mockReturnValue({
    info, cancellationSignal: new AbortController().signal, client: { workflow: { getHandle: () => ({ executeUpdate }) } },
  } as unknown as Context);
  const deliver = async (activity: ActivityState, part: number) => {
    activity.run(() => counter.update((value) => value + 1));
    return await activity.checkpoint(1, part, true);
  };
  try {
    const first = new ActivityState(owner.snapshot());
    const heartbeat = await deliver(first, 1);
    await deliver(first, 2);
    vi.advanceTimersByTime(5_000);
    await deliver(first, 3);
    expect(owner.get("count")).toBe(3);

    info.attempt = 2;
    const retry = new ActivityState(heartbeat!.stateSnapshot, heartbeat!.stateChange);
    await deliver(retry, 2);
    await deliver(retry, 3);
    await deliver(retry, 4);
    vi.advanceTimersByTime(5_000);
    await deliver(retry, 5);
    expect(owner.get("count")).toBe(5);
    expect(executeUpdate).toHaveBeenCalledTimes(4);
  } finally {
    context.mockRestore();
    vi.useRealTimers();
  }
});
