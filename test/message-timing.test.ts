import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { channelFrom } from "../src/channels/host.js";
import { cancelTurn, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { DEFAULT_TASK_QUEUE } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const SESSIONS = 10;
const MESSAGES = 24;
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  const channels = path.join(root, "agents/waiter/channels");
  mkdirSync(channels, { recursive: true });
  writeFileSync(path.join(channels, "slow.ts"), `
    import { defineChannel } from "@nautilusengineering/teve/channels";
    export default defineChannel({
      routes: [],
      async deliver({ message }) {
        const delay = Number(/after (\\d+) ms$/.exec(message ?? "")?.[1] ?? 0);
        await new Promise((resolve) => setTimeout(resolve, delay));
      },
    });
  `);
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=30"],
    },
  });
  worker = await createTeveWorker({
    root, registry, connection: environment.nativeConnection, provider: createMockProvider().provider,
  });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
});

function randomFrom(seed: number) {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return { next, pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)]! };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("every message gets an answer while sessions continue as new, whatever the timing", async () => {
  const client = environment.client;
  const unanswered: string[] = [];
  let runs = 0;
  await Promise.all(Array.from({ length: SESSIONS }, async (_, index) => {
    const random = randomFrom(index + 1);
    const throughChannel = index % 5 !== 0;
    const ref = { agent: "waiter", session: throughChannel ? `slow:${index}` : `direct-${index}` };
    const conversation = channelFrom({ registry, client, taskQueue: DEFAULT_TASK_QUEUE }, "waiter", "slow")(String(index));
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < MESSAGES; i++) {
      const auth = {
        authenticator: "test", principalType: "user", principalId: random.pick(["alice", "alice", "bob"]), attributes: {},
      };
      const turnPolicy = random.pick(["steer", "steer", "queue", undefined] as const);
      const delayed = `hello after ${Math.floor(random.next() * 1_800)} ms`;
      const text = random.pick([`say ${i}`, 'call sleep {"seconds":1}', delayed, delayed]);
      const id = `message-${i}`;
      const answered = async () => {
        if (throughChannel) return (await (await conversation.send(text, { auth, turnPolicy, idempotencyKey: id })).result()).outcome;
        let last: string | undefined;
        const signal = AbortSignal.timeout(45_000);
        for await (const { type } of sendMessage(client, { ...ref, auth, turnPolicy, text, deliveryId: id, signal })) last = type;
        return last?.startsWith("turn.") ? last : undefined;
      };
      const label = `${ref.session} #${i} ${auth.principalId} ${turnPolicy}: ${text}`;
      work.push(Promise.race([
        answered().catch((error: unknown) => {
          if (error instanceof Error && error.message.includes("Failed to query Workflow")) return answered();
          if (error instanceof Error && error.name === "TimeoutError") return undefined;
          throw error;
        }),
        sleep(45_000).then(() => undefined),
      ]).then((outcome) => { if (outcome === undefined) unanswered.push(label); }));
      if (random.next() < 0.05) work.push(cancelTurn(client, ref).catch(() => undefined));
      await sleep(random.next() * (random.next() < 0.5 ? 60 : 700));
    }
    await Promise.all(work);
    for await (const _ of client.workflow.list({ query: `WorkflowId = "${sessionWorkflowId(ref)}"` })) runs++;
  }));
  expect(unanswered).toEqual([]);
  expect(runs).toBeGreaterThan(SESSIONS * 2);
}, 150_000);
