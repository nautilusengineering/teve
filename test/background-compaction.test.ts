import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import type { ModelMessage } from "ai";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { cancelTurn, clearSession, compactSession, getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { CHECKPOINT_MARKER } from "../src/compaction.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider, SUMMARY } from "./mock-model.js";

const agent = "background";
const mock = createMockProvider();
const write = mock.model.doGenerate;
let root: string;
let registry: AgentRegistry;
let client: Client;
let summaries = 0;
let failures = 0;
let hold: Promise<void> | undefined;

mock.model.doGenerate = async (options) => {
  summaries += 1;
  const failing = failures > 0;
  if (failing) failures -= 1;
  await hold;
  if (failing) throw new Error("The model cannot summarize.");
  return write(options);
};

const holdSummaries = () => {
  let release = () => {};
  hold = new Promise((resolve) => {
    release = () => {
      hold = undefined;
      resolve();
    };
  });
  return release;
};

const serve = (extraArgs: string[]) => {
  let environment: TestWorkflowEnvironment;
  let worker: Worker;
  let running: Promise<void>;
  const work = async () => {
    worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
    running = worker.run();
  };
  beforeAll(async () => {
    const cli = temporalCliPath();
    environment = await TestWorkflowEnvironment.createLocal({
      server: { ...(cli ? { executable: { type: "existing-path", path: cli } } : {}), extraArgs },
    });
    client = environment.client;
    await work();
  });
  afterAll(async () => {
    worker.shutdown();
    await running;
    await environment.teardown();
  });
  return async () => {
    worker.shutdown();
    await running;
    await work();
  };
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("compaction");
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  summaries = 0;
  failures = 0;
  hold = undefined;
});

const turn = async (session: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) {
    if (output.type !== "text.delta") outputs.push(output);
  }
  return outputs;
};
const types = (outputs: SessionOutput[]) => outputs.map((output) => output.type);
const settled = (outputs: SessionOutput[]) => outputs.find((output) => output.type === "context.settled");
const conversation = (session: string) => getMessages(client, { agent, session });
const long = (label: string) => `${label} ${"word ".repeat(240)}`.trim();
const lastPrompt = () => JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt ?? []);
const checkpoints = (messages: ModelMessage[]) => messages.filter((message) => message.content === CHECKPOINT_MARKER).length;

const turnsUntil = async (session: string, done: (outputs: SessionOutput[]) => boolean, name = "label") => {
  const labels: string[] = [];
  for (let index = 0; index < 12; index++) {
    labels.push(`${name}${index}`);
    const outputs = await turn(session, long(`${name}${index}`));
    if (done(outputs)) return { labels, outputs };
  }
  throw new Error("The session never got there.");
};

describe("a summary prepared beside the turn", () => {
  const restart = serve([]);

  test("is written before the threshold and replaces only the messages that it covers", async () => {
    const { labels: before } = await turnsUntil("swap", () => summaries === 1);
    expect(checkpoints(await conversation("swap"))).toBe(0);

    const { outputs } = await turnsUntil("swap", (made) => settled(made) !== undefined, "later");
    expect(types(outputs)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
    expect(settled(outputs)).toMatchObject({ kind: "compaction", outcome: "completed" });
    expect((settled(outputs) as { contextTokens: number }).contextTokens).toBeGreaterThan(0);

    const messages = await conversation("swap");
    expect(messages.slice(0, 2)).toEqual([
      { role: "user", content: CHECKPOINT_MARKER },
      { role: "assistant", content: expect.stringContaining(SUMMARY) },
    ]);
    expect(checkpoints(messages)).toBe(1);
    expect(lastPrompt()).not.toContain("label0 word");
    expect(lastPrompt()).toContain(`You said: ${before.at(-1)} word`);
    expect(summaries).toBe(1);
  });

  test("is awaited when the turn reaches the threshold first, and keeps a new tool result whole", async () => {
    const release = holdSummaries();
    await turnsUntil("wait", () => summaries === 1);
    const outputs: SessionOutput[] = [];
    for await (const output of sendMessage(client, { agent, session: "wait", text: 'call big {"size":5000}' })) {
      outputs.push(output);
      if (output.type === "context.started") {
        expect(summaries).toBe(1);
        release();
      }
    }
    expect(settled(outputs)).toMatchObject({ outcome: "completed" });
    expect(outputs.at(-1)?.type).toBe("turn.end");
    const messages = await conversation("wait");
    expect(messages[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
    expect(JSON.stringify(messages).includes("y".repeat(5_000))).toBe(true);
    expect(summaries).toBe(1);
  });

  test("that failed does not fail a turn, and the session compacts at the threshold", async () => {
    failures = 1;
    await turnsUntil("failed", () => summaries === 1);
    const { outputs } = await turnsUntil("failed", (made) => settled(made) !== undefined);
    expect(settled(outputs)).toMatchObject({ outcome: "completed" });
    expect(outputs.at(-1)?.type).toBe("turn.end");
    expect(checkpoints(await conversation("failed"))).toBe(1);
  });

  test("that no longer fits is left, and the session writes a new one", async () => {
    await turnsUntil("large", () => summaries === 1);
    const outputs = await turn("large", 'call big {"size":16000}');
    expect(settled(outputs)).toMatchObject({ outcome: "completed" });
    expect(outputs.at(-1)?.type).toBe("turn.end");
    expect(summaries).toBe(2);
    expect(JSON.stringify(await conversation("large"))).toContain("Truncated by teve");
  });

  test("survives a restart of the worker, before and after it is ready", async () => {
    const release = holdSummaries();
    await turnsUntil("restarted", () => summaries === 1);
    const restarting = restart();
    release();
    await restarting;
    expect(settled(await turn("restarted", "short"))).toBeUndefined();
    await restart();
    const { outputs } = await turnsUntil("restarted", (made) => settled(made) !== undefined, "later");
    expect(settled(outputs)).toMatchObject({ outcome: "completed" });
    expect(checkpoints(await conversation("restarted"))).toBe(1);
    expect(summaries).toBe(1);
  });

  test("is reused by a manual compaction and survives replay on a new worker", async () => {
    const ref = { agent, session: "manual-reuse" };
    await turnsUntil(ref.session, () => summaries === 1);
    await compactSession(client, ref);
    expect(summaries).toBe(1);
    const saved = await conversation(ref.session);
    expect(checkpoints(saved)).toBe(1);
    await restart();
    expect(await conversation(ref.session)).toEqual(saved);
    expect((await turn(ref.session, "next")).at(-1)).toEqual({ type: "turn.end", text: "You said: next" });
  });

  test("clearing during a manual summary cannot restore the old conversation", async () => {
    const ref = { agent, session: "manual-clear" };
    await turn(ref.session, "old history");
    const release = holdSummaries();
    const result = expect(compactSession(client, ref)).rejects.toMatchObject({ cause: { type: "CompactionFailed" } });
    try {
      await expect.poll(() => summaries).toBe(1);
      await clearSession(client, ref);
    } finally {
      release();
    }
    await result;
    expect(await conversation(ref.session)).toEqual([]);
    expect((await turn(ref.session, "new")).at(-1)).toEqual({ type: "turn.end", text: "You said: new" });
    expect(lastPrompt()).not.toContain("old history");
  });

  test("is dropped by a clear", async () => {
    const release = holdSummaries();
    await turnsUntil("cleared", () => summaries === 1);
    await clearSession(client, { agent, session: "cleared" });
    release();
    expect((await turn("cleared", "and now?")).at(-1)).toEqual({ type: "turn.end", text: "You said: and now?" });
    expect(await conversation("cleared")).toHaveLength(2);
  });

  test("does not hold up a cancel while a turn waits for it", async () => {
    const release = holdSummaries();
    await turnsUntil("stopped", () => summaries === 1);
    const outputs: SessionOutput[] = [];
    for await (const output of sendMessage(client, { agent, session: "stopped", text: 'call big {"size":5000}' })) {
      outputs.push(output);
      if (output.type === "context.started") await cancelTurn(client, { agent, session: "stopped" });
    }
    expect(settled(outputs)).toMatchObject({ outcome: "cancelled" });
    expect(outputs.at(-1)?.type).toBe("turn.cancelled");
    release();
    const next = await turn("stopped", "and now?");
    expect(next.at(-1)).toEqual({ type: "turn.end", text: "You said: and now?" });
    expect(checkpoints(await conversation("stopped"))).toBe(1);
    expect(summaries).toBe(1);
  });
});

describe("a session that continues as a new run", () => {
  serve(["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=20"]);

  test("waits for a summary that is being written, and carries it", async () => {
    const runId = async () => (await client.workflow.getHandle(sessionWorkflowId({ agent, session: "carried" })).describe()).runId;
    const release = holdSummaries();
    await turnsUntil("carried", () => summaries === 1);
    const writing = await runId();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await runId()).toBe(writing);
    release();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled(await turn("carried", "short"))).toBeUndefined();
    await expect.poll(runId, { timeout: 10_000 }).not.toBe(writing);

    const { outputs } = await turnsUntil("carried", (made) => settled(made) !== undefined, "later");
    expect(settled(outputs)).toMatchObject({ outcome: "completed" });
    expect(summaries).toBe(1);
    expect(checkpoints(await conversation("carried"))).toBe(1);
  });
});
