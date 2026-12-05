import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@temporalio/client";
import { ExternalStorage, type Payload, type StorageDriver, StorageDriverClaim } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const stored = new Map<string, Payload>();
const driver: StorageDriver = {
  name: "memory",
  type: "test.memory",
  async store(_context, payloads) {
    return payloads.map((payload) => {
      const key = String(stored.size);
      stored.set(key, payload);
      return new StorageDriverClaim({ key });
    });
  },
  async retrieve(_context, claims) {
    return claims.map((claim) => {
      const payload = stored.get(claim.claimData.key ?? "");
      if (payload === undefined) throw new Error(`No payload has the key ${claim.claimData.key}.`);
      return payload;
    });
  },
};
const dataConverter = { externalStorage: new ExternalStorage({ drivers: [driver] }) };

const PAYLOAD_LIMIT = 2 * 1024 * 1024;
const MESSAGE_BYTES = 500_000;

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  writeFileSync(
    path.join(root, "agents", "echo", "agent.ts"),
    'import { defineAgent } from "@nautilusengineering/teve";\n\nexport default defineAgent({ model: "mock", maxSteps: 3, compaction: false });\n'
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
  client = new Client({ connection: environment.connection, namespace: environment.namespace ?? "default", dataConverter });
  worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    provider: mock.provider,
    dataConverter,
  });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

test("a session whose state is over Temporal's payload limit runs, and continues as a new run", async () => {
  const ref = { agent: "echo", session: "large" };
  const runs = new Set<string>();
  for (let index = 0; index < 8; index++) {
    const text = `${index}:${"x".repeat(MESSAGE_BYTES)}`;
    let last: unknown;
    for await (const output of sendMessage(client, { ...ref, text })) last = output;
    expect(last).toEqual({ type: "turn.end", text: `You said: ${text}` });
    runs.add((await client.workflow.getHandle(sessionWorkflowId(ref)).describe()).runId);
  }

  expect(runs.size).toBeGreaterThan(1);
  const conversation = JSON.stringify(await getMessages(client, ref));
  expect(conversation.length).toBeGreaterThan(PAYLOAD_LIMIT);
  expect(conversation).toContain("0:xxx");
  expect(stored.size).toBeGreaterThan(0);
}, 120_000);
