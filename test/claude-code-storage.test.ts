import { rmSync } from "node:fs";
import { Client } from "@temporalio/client";
import { ExternalStorage, type Payload, type StorageDriver, StorageDriverClaim } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { HANDOFF_REQUEST } from "../src/compaction.js";
import { temporalCliPath } from "../src/connect.js";
import {
  CLAUDE_SESSION_QUERY,
  CLAUDE_TRANSCRIPT_LIMIT_BYTES,
  CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES,
  type ClaudeSessionPage,
} from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { createScriptedClaudeSdk } from "./claude-sdk.js";
import { copyFixture } from "./helpers.js";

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
const LINE = 250_000;

const scripted = createScriptedClaudeSdk();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
const before = { key: process.env.ANTHROPIC_API_KEY, token: process.env.CLAUDE_CODE_OAUTH_TOKEN };

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  root = copyFixture("claude-project");
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=20"],
    },
  });
  client = new Client({ connection: environment.connection, namespace: environment.namespace ?? "default", dataConverter });
  worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    dataConverter,
    claudeSdk: async () => scripted.sdk,
  });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
  if (before.key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = before.key;
  if (before.token !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = before.token;
});

const ref = { agent: "coder", session: "stored" };

async function turn(text: string) {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text })) {
    if (output.type !== "text.delta") outputs.push(output);
  }
  return outputs;
}
const types = (outputs: SessionOutput[]) => outputs.map((output) => output.type);

async function transcript() {
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  const batches: ClaudeSessionPage["batches"] = [];
  for (let from = 0; ; ) {
    const page = await handle.query<ClaudeSessionPage, [number]>(CLAUDE_SESSION_QUERY, from);
    batches.push(...page.batches);
    if (page.next >= page.end) return batches;
    from = page.next;
  }
}
const sizeOf = (batches: ClaudeSessionPage["batches"]) => batches.reduce((sum, batch) => sum + batch.bytes, 0);
const runId = async () => (await client.workflow.getHandle(sessionWorkflowId(ref)).describe()).runId;

test("with External Storage, a session carries a transcript of megabytes to its next run and does not summarize", async () => {
  const runs = new Set<string>();
  for (let index = 0; index < 6; index++) {
    expect(types(await turn("write 2"))).toEqual(["message.user", "turn.end"]);
    runs.add(await runId());
  }
  expect(6 * 2 * LINE).toBeGreaterThan(PAYLOAD_LIMIT);
  expect(6 * 2 * LINE).toBeGreaterThan(CLAUDE_TRANSCRIPT_LIMIT_BYTES);

  expect(runs.size).toBeGreaterThan(1);
  const largest = Math.max(...[...stored.values()].map((payload) => payload.data?.length ?? 0));
  expect(largest).toBeGreaterThan(PAYLOAD_LIMIT);

  const batches = await transcript();
  const lines = batches.flatMap((batch) => batch.lines);
  expect(lines.filter((line) => String(line.filler).length === LINE)).toHaveLength(12);
  expect(lines).toHaveLength(6 * 4);
  expect(sizeOf(batches)).toBeGreaterThan(6 * 2 * LINE);
  expect((await turn("count")).at(-1)).toEqual({ type: "turn.end", text: "6 earlier messages" });
  expect(scripted.queries.at(-1)?.prior).toBe(6 * 4);
  expect(scripted.queries.filter((query) => query.first === HANDOFF_REQUEST)).toHaveLength(0);
}, 180_000);

test("with External Storage, a transcript of 8 MB still ends the conversation in Claude Code with a summary", async () => {
  const held = sizeOf(await transcript());
  const more = Math.ceil((CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES - held) / LINE);
  expect(held).toBeLessThan(CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES - LINE);

  expect(types(await turn(`write ${more - 1}`))).toEqual(["message.user", "turn.end"]);
  expect(sizeOf(await transcript())).toBeLessThan(CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES);

  const outputs = await turn("write 1");
  expect(types(outputs)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
  expect(outputs[1]).toMatchObject({ type: "context.started", inputTokens: 10 });
  expect(outputs[2]).toMatchObject({ outcome: "completed", stage: "summary-only" });

  expect(await transcript()).toEqual([]);
  expect((await turn("count")).at(-1)).toEqual({ type: "turn.end", text: "0 earlier messages" });
  expect(scripted.queries.at(-1)?.options.resume).toBeUndefined();
  expect(scripted.queries.at(-1)?.first).toMatch(/^Summary of our conversation so far:\nSUMMARY of \d+ messages\n\ncount$/);
}, 180_000);
