import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { customProvider } from "ai";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  CACHE_TOPIC,
  type CacheEvent,
  EVENTS_QUERY,
  type EventsPage,
  READ_FROM_QUERY,
  type ReadFrom,
  type SessionInput,
} from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { fakeAnthropic } from "./fake-anthropic.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const fake = fakeAnthropic();
const provider = customProvider({
  languageModels: { "claude-sonnet-5-5": fake.anthropic("claude-sonnet-5-5") },
  fallbackProvider: createMockProvider().provider,
});
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

const ref = { agent: "patient", session: "idle" };

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  mkdirSync(path.join(root, "agents", "patient"));
  writeFileSync(path.join(root, "agents", "patient", "instructions.md"), "You answer questions about the weather.\n");
  writeFileSync(
    path.join(root, "agents", "patient", "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";\n\nexport default defineAgent({\n  model: "claude-sonnet-5-5",\n  sessionTimeout: "1 hour",\n  eventHistoryBytes: 1_000_000,\n  modelOptions: { promptCacheKeepWarm: { interval: "2 seconds", maxIdle: "13 seconds" } },\n});\n`
  );
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=40"],
    },
  });
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const handle = () => client.workflow.getHandle(sessionWorkflowId(ref));
const runId = async () => (await handle().describe()).runId;

const turn = async (text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text })) outputs.push(output);
  return outputs.filter((output) => output.type !== "text.delta").at(-1);
};

const carried = async () => {
  const started = (await handle().fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
  const [input] = (started?.input?.payloads ?? []).map((payload) => defaultPayloadConverter.fromPayload<SessionInput>(payload));
  return input?.carried;
};

const cacheEvents = async () => {
  const stream = WorkflowStreamClient.create(client, sessionWorkflowId(ref));
  const { start, end } = await handle().query<ReadFrom, [number]>(READ_FROM_QUERY, await stream.getOffset());
  const events: CacheEvent[] = [];
  if (end === start) return events;
  for await (const item of stream.subscribe<CacheEvent>([CACHE_TOPIC], start, { resultType: true })) {
    events.push(item.data);
    if (item.offset >= end - 1) break;
  }
  return events;
};

test("a session that waits continues as new between keep-warm requests, and the next run goes on with the wait", async () => {
  fake.state.answer = "It is sunny.";
  expect(await turn("first w-patient")).toEqual({ type: "turn.end", text: "It is sunny." });
  expect(await turn("second")).toEqual({ type: "turn.end", text: "It is sunny." });
  const afterTurns = await runId();
  const before = await getMessages(client, ref);

  const runs = new Set([afterTurns]);
  await expect
    .poll(
      async () => {
        runs.add(await runId());
        return fake.warm("w-patient").length;
      },
      { timeout: 60_000, interval: 500 }
    )
    .toBeGreaterThanOrEqual(5);
  expect(runs.size).toBeGreaterThan(1);

  const state = await carried();
  expect(state?.keepWarm).toMatchObject({
    agent: {
      name: "patient",
      sessionTimeout: "1 hour",
      eventHistoryBytes: 1_000_000,
      cacheKeepWarm: { intervalMs: 2_000, maxIdleMs: 13_000, ttlMs: 300_000 },
    },
    turn: { id: expect.any(String) },
  });
  expect(state?.keepWarm?.touched).toBeGreaterThan(state?.keepWarm?.since ?? Number.POSITIVE_INFINITY);

  await expect.poll(async () => (await cacheEvents()).at(-1), { timeout: 60_000 }).toMatchObject({ type: "keep-warm.ended", reason: "idle-limit" });
  const sent = fake.warm("w-patient").length;
  expect(sent).toBeGreaterThanOrEqual(5);
  expect(sent).toBeLessThanOrEqual(6);
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  expect(fake.warm("w-patient")).toHaveLength(sent);

  for (const request of fake.warm("w-patient")) {
    expect(request.max_tokens).toBe(0);
    expect(request.messages.map((message) => (message as { role: string }).role)).toEqual(["user", "assistant", "user"]);
  }
  expect(await getMessages(client, ref)).toEqual(before);
  const events: EventsPage["events"] = [];
  for (let from = 0; ; ) {
    const page = await handle().query<EventsPage, [number]>(EVENTS_QUERY, from);
    events.push(...page.events);
    if (page.next >= page.end) break;
    from = page.next;
  }
  expect(events.flatMap(([, event]) => (event.type === "message.user" ? [event.text] : []))).toEqual(["first w-patient", "second"]);

  expect(await turn("third")).toEqual({ type: "turn.end", text: "It is sunny." });
  expect(await getMessages(client, ref)).toHaveLength(6);
  await expect.poll(() => fake.warm("w-patient").length, { timeout: 30_000 }).toBeGreaterThan(sent);
});
