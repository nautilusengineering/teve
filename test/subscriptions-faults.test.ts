import { AiSdkPlugin } from "@temporalio/ai-sdk";
import { Context } from "@temporalio/activity";
import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  emitToSubscriptionRoute, registerChannelSubscription, retireSessionSubscriptions, stopChannelSubscription, subscriptionRouteIdentity,
} from "../src/subscriptions/client.js";
import { channelEventKey, encodeWatchId, subscriptionRouteWorkflowId } from "../src/subscriptions/keys.js";
import {
  EMIT_EVENT_UPDATE, MAX_BINDINGS_PER_ROUTE, MAX_CONCURRENT_SUBSCRIPTION_STOPS, MAX_TOMBSTONES, MIN_TTL_MS,
  REGISTER_SUBSCRIPTION_UPDATE, ROUTE_CAN_UPDATE_THRESHOLD, SUBSCRIPTION_ROUTE_WORKFLOW, SubscriptionCapacityError,
  type DeliverSubscriptionEventInput, type RegisterSubscriptionRequest, type SubscriptionRoute, type SubscriptionRouteInput,
} from "../src/subscriptions/types.js";
import { createMockProvider } from "./mock-model.js";

const taskQueue = "subscription-faults";
const deliveries: (DeliverSubscriptionEventInput & { runId: string | undefined })[] = [];
const routeDrain = Promise.withResolvers<void>();
let environment: TestWorkflowEnvironment;
let worker: Worker | undefined;
let running: Promise<void> | undefined;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  environment = await TestWorkflowEnvironment.createTimeSkipping();
  worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    plugins: [new AiSdkPlugin({ modelProvider: createMockProvider().provider })],
    workflowsPath: new URL("../src/workflow.ts", import.meta.url).pathname,
    activities: {
      async deliverSubscriptionEvent(delivery: DeliverSubscriptionEventInput) {
        deliveries.push({ ...delivery, runId: Context.current().info.workflowExecution?.runId });
        if (delivery.occurrence.id === "hold-route-drain") await routeDrain.promise;
        return "delivered";
      },
    },
  });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
});

const routeFor = (repo: string): SubscriptionRoute => ({
  agent: "test", channelName: "github", event: "check_suite.completed", input: { repo },
});

const routeHandle = (route: SubscriptionRoute) => environment.client.workflow.getHandle(
  subscriptionRouteWorkflowId({ ...route, key: channelEventKey(route.event, route.input) }),
);

const occurrence = (id: string) => ({ id, data: {} });

async function registration(
  route: SubscriptionRoute, sessionId: string, operationId = sessionId, ttlMs = MIN_TTL_MS,
) {
  return {
    ...route, sessionId, firstExecutionRunId: `lineage-${sessionId}`, auth: null, taskQueue,
    operationId, ttlMs, deadlineAt: (await environment.currentTimeMs()) + 60_000,
  };
}

const register = async (...args: Parameters<typeof registration>) =>
  registerChannelSubscription(environment.client, await registration(...args));

const stop = (id: string, sessionId: string) => stopChannelSubscription(environment.client, {
  id, sessionId, firstExecutionRunId: `lineage-${sessionId}`, auth: null, reason: "caller",
});

async function emit(route: SubscriptionRoute, id: string) {
  return emitToSubscriptionRoute(environment.client, {
    ...route, occurrence: occurrence(id), deadlineAt: (await environment.currentTimeMs()) + 60_000,
  });
}

async function continueRoute(route: SubscriptionRoute, receipt: string, matched: boolean) {
  const handle = routeHandle(route);
  const { runId } = await handle.describe();
  const deadlineAt = (await environment.currentTimeMs()) + 60_000;
  // Replay the same update at the application level to reach the route's rollover threshold
  // without reserving extra deliveries or filling the receipt table.
  for (let index = 0; index < ROUTE_CAN_UPDATE_THRESHOLD; index++) {
    const result = await handle.executeUpdate(EMIT_EVENT_UPDATE, {
      args: [{ occurrence: occurrence(receipt), deadlineAt }],
    });
    expect(result).toEqual({ matched, deduplicated: true });
  }
  await expect.poll(async () => (await handle.describe()).runId).not.toBe(runId);
}

test("lost true and false emit replies keep their original result after the route rolls over", async () => {
  const route = routeFor("emit-receipts");
  const realClient = environment.client;
  const dropReplies = {
    connection: realClient.connection,
    workflow: {
      getHandle(workflowId: string) {
        const handle = realClient.workflow.getHandle(workflowId);
        return { async executeUpdate(...args: Parameters<typeof handle.executeUpdate>) {
          await handle.executeUpdate(...args);
          throw new Error("Emit reply lost after the route accepted the occurrence.");
        } };
      },
    },
  } as unknown as Client;
  const request = (id: string) => ({ ...route, occurrence: occurrence(id), deadlineAt: Date.now() + 60_000 });
  const matched = request("matched");
  const unmatched = request("unmatched");
  const a = await register(route, "a");
  expect(a.status).toBe("active");
  await expect(emitToSubscriptionRoute(dropReplies, matched)).rejects.toThrow("Emit reply lost");
  await expect.poll(() => deliveries.filter(({ binding }) => binding.watchId === a.id).map(({ occurrence }) => occurrence.id))
    .toEqual(["matched"]);
  expect(await stop(a.id, "a")).toMatchObject({ stopped: true });
  await expect(emitToSubscriptionRoute(dropReplies, unmatched)).rejects.toThrow("Emit reply lost");
  await continueRoute(route, "matched", true);

  const b = await register(route, "b");
  expect(b.status).toBe("active");
  expect(await emitToSubscriptionRoute(realClient, matched)).toBe(true);
  expect(await emitToSubscriptionRoute(realClient, unmatched)).toBe(false);
  expect(await emit(route, "fresh")).toBe(true);
  await expect.poll(() => deliveries.filter(({ binding }) => binding.watchId === b.id).map(({ occurrence }) => occurrence.id))
    .toEqual(["fresh"]);
});

test("a delayed registration cannot reopen its stopped generation after rollover", async () => {
  const route = routeFor("register-receipt");
  const original = await registration(route, "same", "original");
  const a = await registerChannelSubscription(environment.client, original);
  expect(a.status).toBe("active");
  expect(await stop(a.id, "same")).toMatchObject({ stopped: true });
  expect(await emit(route, "parked")).toBe(false);
  await continueRoute(route, "parked", false);
  expect(await registerChannelSubscription(environment.client, original)).toEqual({ status: "stopped", id: a.id });
  const refresh = {
    ...await registration(route, "same", "delayed-refresh"),
    generation: original.operationId, expectedGeneration: original.operationId,
  };
  expect(await registerChannelSubscription(environment.client, refresh)).toEqual({ status: "stopped", id: a.id });
  expect(await emit(route, "still-parked")).toBe(false);
  const fresh = await register(route, "same", "fresh");
  expect(fresh).toMatchObject({ status: "active" });
  expect(fresh.id).not.toBe(a.id);
  expect(await registerChannelSubscription(environment.client, refresh)).toEqual({ status: "stopped", id: a.id });
  expect(await registerChannelSubscription(environment.client, {
    ...refresh, operationId: "refresh-after-replacement",
  })).toEqual({ status: "stopped", id: a.id });
  expect(await emit(route, "after-fresh-register")).toBe(true);
});

test("an occurrence admitted during the route's delivery drain reaches the successor run", async () => {
  const route = routeFor("route-drain");
  await register(route, "draining");
  const handle = routeHandle(route);
  const { runId } = await handle.describe();
  const oldRun = environment.client.workflow.getHandle(handle.workflowId, runId);
  try {
    expect(await emit(route, "hold-route-drain")).toBe(true);
    await expect.poll(() => deliveries.find(({ occurrence }) => occurrence.id === "hold-route-drain")?.runId).toBe(runId);
    const deadlineAt = (await environment.currentTimeMs()) + 60_000;
    for (let index = 2; index < ROUTE_CAN_UPDATE_THRESHOLD; index++) {
      await handle.executeUpdate(EMIT_EVENT_UPDATE, {
        args: [{ occurrence: occurrence("hold-route-drain"), deadlineAt }],
      });
    }
    expect(await emit(route, "during-route-drain")).toBe(true);
    expect((await handle.describe()).runId).toBe(runId);
    expect(deliveries.some(({ occurrence }) => occurrence.id === "during-route-drain")).toBe(false);
  } finally {
    routeDrain.resolve();
  }
  await expect.poll(async () => (await handle.describe()).runId).not.toBe(runId);
  const successorRun = (await handle.describe()).runId;
  const history = await oldRun.fetchHistory();
  const carried = history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.input?.payloads?.[0];
  if (carried === undefined) throw new Error("Missing route continuation input.");
  expect(defaultPayloadConverter.fromPayload<SubscriptionRouteInput>(carried).carry?.pendingDeliveries
    .map(({ occurrence }) => occurrence.id)).toEqual(["during-route-drain"]);
  await expect.poll(() => deliveries.filter(({ occurrence }) => occurrence.id === "during-route-drain").map(({ runId }) => runId))
    .toEqual([successorRun]);
});

test("cleanup can fence a create whose first registration reaches the route after session close", async () => {
  const route = routeFor("late-create");
  const registrationInput = await registration(route, "cancelled-before-commit");
  const { sessionId, firstExecutionRunId, operationId, deadlineAt } = registrationInput;
  const identity = subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, null);
  const id = encodeWatchId({ ...identity, generation: operationId });
  await retireSessionSubscriptions(environment.client, {
    sessionId, firstExecutionRunId, taskQueue, deadlineAt,
    subscriptions: [{ id, createRoute: route, deadlineAt }],
  });
  expect(await registerChannelSubscription(environment.client, registrationInput)).toEqual({ status: "stopped", id });
  expect(await emit(route, "after-late-create")).toBe(false);
});

test("session-end cleanup succeeds even when the tombstone table is full and blocks a delayed create after old tombstones expire", async () => {
  const route = routeFor("full-tombstone-cleanup");
  const now = await environment.currentTimeMs();
  const routeId = subscriptionRouteWorkflowId({ ...route, key: channelEventKey(route.event, route.input) });
  const fullTombstones = Array.from({ length: MAX_TOMBSTONES }, (_, index) => ({
    bindingId: `old-binding-${index}`,
    generation: `old-gen-${index}`,
    operationId: `old-op-${index}`,
    watchId: `old-watch-${index}`,
    expiresAt: now + 5_000,
  }));
  await environment.client.workflow.start(SUBSCRIPTION_ROUTE_WORKFLOW, {
    workflowId: routeId,
    taskQueue,
    args: [{
      ...route,
      carry: {
        bindings: [],
        pendingDeliveries: [],
        emitReceipts: [],
        registerReceipts: [],
        tombstones: fullTombstones,
      },
    } satisfies SubscriptionRouteInput],
  });

  const registrationInput = await registration(route, "closed-while-full");
  const { sessionId, firstExecutionRunId, operationId, deadlineAt } = registrationInput;
  const identity = subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, null);
  const id = encodeWatchId({ ...identity, generation: operationId });
  await retireSessionSubscriptions(environment.client, {
    sessionId, firstExecutionRunId, taskQueue, deadlineAt,
    subscriptions: [{ id, createRoute: route, deadlineAt }],
  });

  await environment.sleep(10_000);
  expect(await registerChannelSubscription(environment.client, registrationInput)).toEqual({ status: "stopped", id });
  expect(await emit(route, "after-full-tombstone-late-create")).toBe(false);
});

test("cleanup runs at most eight stops at a time and attempts the rest after a failure", async () => {
  const route = routeFor("bounded-cleanup");
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const client = {
    connection: { withDeadline: async (_deadline: number, run: () => Promise<unknown>) => run() },
    workflow: { getHandle: () => ({ async executeUpdate() {
      const attempt = ++calls;
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await Promise.resolve();
      inFlight--;
      if (attempt === 1) throw new Error("Stop reply lost.");
      return { stopped: true, found: true, authorized: true };
    } }) },
  } as unknown as Client;
  const subscriptions = Array.from({ length: 19 }, (_, index) => ({
    id: encodeWatchId({ routeWorkflowId: routeHandle(route).workflowId, bindingId: "binding", generation: `watch-${index}` }),
  }));
  await expect(retireSessionSubscriptions(client, {
    sessionId: "session", firstExecutionRunId: "lineage", taskQueue, deadlineAt: Date.now() + 60_000, subscriptions,
  })).rejects.toThrow("Could not retire all session subscriptions.");
  expect(maxInFlight).toBe(MAX_CONCURRENT_SUBSCRIPTION_STOPS);
  expect(calls).toBe(subscriptions.length);
});

test("expired updates cannot reactivate a parked route", async () => {
  const route = routeFor("deadlines");
  const original = await register(route, "deadline");
  expect(await stop(original.id, "deadline")).toMatchObject({ stopped: true });
  const handle = routeHandle(route);
  const deadlineAt = (await environment.currentTimeMs()) - 1;
  const expired = { cause: { type: "SUBSCRIPTION_DEADLINE_EXPIRED", nonRetryable: true } };
  await expect(handle.executeUpdate(REGISTER_SUBSCRIPTION_UPDATE, {
    args: [{
      bindingId: "expired-binding", generation: "expired", operationId: "expired", watchId: "expired-watch",
      sessionId: "deadline", firstExecutionRunId: "lineage-deadline", auth: null, ttlMs: MIN_TTL_MS, deadlineAt,
    } satisfies RegisterSubscriptionRequest],
  })).rejects.toMatchObject(expired);
  await expect(handle.executeUpdate(EMIT_EVENT_UPDATE, {
    args: [{ occurrence: occurrence("expired-emit"), deadlineAt }],
  })).rejects.toMatchObject(expired);
  expect(await emit(route, "still-stopped")).toBe(false);
});

test("route capacity rejects registration and emission with a retryable error", async () => {
  const route = routeFor("capacity");
  for (let index = 0; index < MAX_BINDINGS_PER_ROUTE; index++) {
    expect((await register(route, `capacity-${index}`)).status).toBe("active");
  }
  await expect(register(route, "overflow")).rejects.toBeInstanceOf(SubscriptionCapacityError);
  const rejected = emitToSubscriptionRoute(environment.client, {
    ...route, occurrence: { id: "too-large-to-fan-out", data: { message: "x".repeat(16 * 1024) } },
  });
  await expect(rejected).rejects.toBeInstanceOf(SubscriptionCapacityError);
  await expect(rejected).rejects.toMatchObject({
    retryable: true,
    cause: { cause: { nonRetryable: false } },
  });
});

test("a finite TTL expires the watch and the route exits after its receipts and tombstone expire", async () => {
  const route = routeFor("expiry");
  const registered = await register(route, "finite");
  expect(registered.status).toBe("active");
  expect(await emit(route, "before-expiry")).toBe(true);
  await expect.poll(() => deliveries.some(({ binding }) => binding.watchId === registered.id)).toBe(true);

  await environment.sleep(MIN_TTL_MS + 1);
  expect(await emit(route, "after-expiry")).toBe(false);
  const handle = routeHandle(route);
  expect((await handle.describe()).status.name).toBe("RUNNING");

  await expect(handle.result()).resolves.toBeUndefined();
  expect((await handle.describe()).status.name).toBe("COMPLETED");
  expect(await emit(route, "after-exit")).toBe(false);
});
