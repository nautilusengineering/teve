import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { getMessages, type SessionOutput, sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("memory");
  process.env.TEVE_TEST_MEMORY_LOG = path.join(root, "memory.log");
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const user = (principalId: string) => ({ attributes: {}, authenticator: "test", principalId, principalType: "user" });
const alice = user("alice");
const bob = user("bob");

const send = async (session: string, text: string, auth: ReturnType<typeof user> | null = alice, agent = "keeper") => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text, ...(auth !== null && { auth }) })) outputs.push(output);
  return outputs;
};

type Entry = { phase: string; key: string; [field: string]: unknown };
const entries = (): Entry[] => {
  const log = path.join(root, "memory.log");
  return existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry)
    : [];
};
const lastPrompt = () => JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt ?? []);
const waitFor = async (check: () => boolean) => {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  expect(check()).toBe(true);
};

test("a slot captures each turn, and a later session of the same caller recalls it", async () => {
  await send("first", "my locker code is 4471");
  await waitFor(() => entries().some((entry) => entry.phase === "turn.completed"));
  const captured = entries().find((entry) => entry.phase === "turn.completed") as Entry & { said: string[]; turn: { sequence: number } };
  expect(captured.said).toEqual(["user: my locker code is 4471", "assistant: You said: my locker code is 4471"]);
  expect(captured.turn.sequence).toBe(0);

  await send("second", "what is my locker code?");
  const prompt = lastPrompt();
  expect(prompt).toContain('Recalled from memory \\"notes\\"');
  expect(prompt).toContain("my locker code is 4471");
  expect(prompt.indexOf("NOTES:")).toBeLessThan(prompt.indexOf("what is my locker code?"));
});

test("the scope keeps one caller's memory from another, and a null scope turns the slot off", async () => {
  await send("bobs", "hello from bob", bob);
  expect(lastPrompt()).not.toContain("4471");

  const before = entries().length;
  await send("anonymous", "hello from nobody", null);
  expect(lastPrompt()).not.toContain("Recalled from memory");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(entries().length).toBe(before);
});

test("the model calls a slot's tool as <slot>__<tool>, bound to the turn's scope", async () => {
  const outputs = await send("tools", 'call notes__search {"q":"4471"}');
  const result = outputs.find((output) => output.type === "tool.result" && output.tool === "notes__search");
  expect(result?.type === "tool.result" && result.output).toMatchObject({
    found: ["user: my locker code is 4471", "assistant: You said: my locker code is 4471"],
  });
  const key = (entries().find((entry) => entry.phase === "turn.completed") as Entry).key;
  expect(result?.type === "tool.result" && (result.output as { key: string }).key).toBe(key);
  const tools = JSON.stringify(mock.model.doStreamCalls.at(-1)?.tools ?? []);
  expect(tools).toContain("Notes from earlier sessions.\\n\\nSearch the notes.");
});

test("a slot's endsTurn tool ends the turn with no reply, and the model reads eve's sentence", async () => {
  const before = mock.model.doStreamCalls.length;
  const outputs = await send("ask", 'call notes__ask {"question":"Which repo?"}');
  expect(outputs.find((output) => output.type === "tool.result" && output.tool === "notes__ask"))
    .toMatchObject({ output: { asked: "Which repo?" } });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });
  expect(mock.model.doStreamCalls.length - before).toBe(1);
  const ask = mock.model.doStreamCalls.at(-1)?.tools?.find((tool) => tool.name === "notes__ask");
  expect(ask?.type === "function" && ask.description)
    .toMatch(/^Notes from earlier sessions\.\n\nAsk the person one question\.\n\nCalling this tool ends your turn once it succeeds/);
});

test("fileMemory keeps one document for each principal, which the model edits and a later session recalls", async () => {
  const saved = await send("file-1", 'call memory__save_memory {"text":"  Likes   oolong tea. "}', alice, "filer");
  expect(saved.some((output) => output.type === "tool.result" && output.tool === "memory__save_memory")).toBe(true);

  await send("file-2", "what do I like?", alice, "filer");
  expect(lastPrompt()).toContain("0: Likes oolong tea.");
  await send("file-3", "what do I like?", bob, "filer");
  expect(lastPrompt()).not.toContain("oolong");

  await send("file-4", 'call memory__save_memory {"text":""}', alice, "filer");
  await send("file-5", 'call memory__remove_memory {"index":0}', alice, "filer");
  await send("file-6", "what do I like?", alice, "filer");
  expect(lastPrompt()).toContain("No memories are saved.");

  await send("file-7", "hello", null, "filer");
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.tools ?? [])).not.toContain("memory__save_memory");
});

test("a slot captures the conversation before a compaction rewrites it", async () => {
  const long = (label: string) => `${label} ${"word ".repeat(240)}`.trim();
  for (const label of ["one", "two", "three", "four", "five", "six", "seven"]) await send("long", long(label));
  const requested = entries().filter((entry) => entry.phase === "compaction.requested");
  expect(requested.length).toBeGreaterThan(0);
  expect(requested[0]).toMatchObject({ compaction: { modelId: "mock" } });
  expect((requested[0] as unknown as { count: number }).count).toBeGreaterThan(2);

  const summarized = mock.model.doStreamCalls
    .map((call) => JSON.stringify(call.prompt))
    .filter((prompt) => prompt.includes("Summary of our conversation so far:"));
  expect(summarized.length).toBeGreaterThan(0);
  for (const prompt of summarized) expect(prompt).toContain("Recalled from memory");
  const kept = JSON.stringify(await getMessages(client, { agent: "keeper", session: "long" }));
  expect(kept).toContain("Summary of our conversation so far:");
  expect(kept).not.toContain("Recalled from memory");
  expect(JSON.stringify(requested)).not.toContain("Recalled from memory");
});

test("an agent without memory calls no memory activity", async () => {
  let settled = -1;
  await waitFor(() => {
    const now = entries().length;
    const same = now === settled;
    settled = now;
    return same;
  });
  const before = entries().length;
  const calls = mock.model.doStreamCalls.length;
  await send("plain", "hello", alice, "plain");
  expect(mock.model.doStreamCalls.length).toBe(calls + 1);
  expect(lastPrompt()).not.toContain("Recalled from memory");
  expect(entries().length).toBe(before);
});

test("the load, recall and capture activities each look up the agent once", async () => {
  const get = vi.spyOn(registry, "get");
  try {
    const owner = user("registry-lookup");
    expect((await send("registry-lookup", "count lookups", owner)).at(-1)).toMatchObject({ type: "turn.end" });
    await waitFor(() => entries().some((entry) => entry.phase === "turn.completed" && JSON.stringify(entry.said).includes("count lookups")));
    expect(get.mock.calls).toEqual([["keeper"], ["keeper"], ["keeper"]]);
  } finally {
    get.mockRestore();
  }
});
