import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import type { ModelMessage } from "ai";
import { afterAll, beforeAll, expect, test } from "vitest";
import { cancelTurn, compactSession, getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { CHECKPOINT_MARKER } from "../src/compaction.js";
import { COMPACT_UPDATE } from "../src/types.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider, NO_SUMMARY, SUMMARY } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("compaction");
  const registry = new AgentRegistry(root);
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

const turn = async (session: string, text: string, agent = "compactor") => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) outputs.push(output);
  return outputs;
};
const types = (outputs: SessionOutput[]) => outputs.flatMap((output) => (output.type === "text.delta" ? [] : [output.type]));
const conversation = (session: string, agent = "compactor") => getMessages(client, { agent, session });
const long = (label: string) => `${label} ${"word ".repeat(240)}`.trim();
const textOf = (message: ModelMessage | undefined) =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
const summaryRequest = () => JSON.stringify(mock.model.doGenerateCalls.at(-1)?.prompt ?? []);
const expectPairedTools = (messages: ModelMessage[]) => {
  const calls = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.content !== "string") {
      for (const part of message.content) if (part.type === "tool-call") calls.add(part.toolCallId);
    }
    if (message.role === "tool") {
      for (const part of message.content) if (part.type === "tool-result") expect(calls.has(part.toolCallId)).toBe(true);
    }
  }
};

test("a conversation that nears the context window is replaced by a summary and its last messages", async () => {
  for (const label of ["one", "two", "three"]) {
    expect(types(await turn("long", long(label)))).toEqual(["message.user", "turn.end"]);
  }
  expect(await conversation("long")).toHaveLength(6);
  expect(mock.model.doGenerateCalls).toHaveLength(0);

  const fourth = await turn("long", "the fourth message");
  expect(types(fourth)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
  expect(fourth.find((output) => output.type === "context.settled")).toMatchObject({
    kind: "compaction",
    outcome: "completed",
    stage: "tail",
  });
  const started = fourth.find((output) => output.type === "context.started");
  expect(started).toMatchObject({ kind: "compaction" });
  expect((started as { inputTokens: number }).inputTokens).toBeGreaterThan(1_500);
  expect(fourth.at(-1)).toEqual({ type: "turn.end", text: "You said: the fourth message" });

  expect(mock.model.doGenerateCalls).toHaveLength(1);
  expect(summaryRequest()).toContain("CONTEXT CHECKPOINT COMPACTION");
  expect(summaryRequest()).toContain("one word word");
  expect(summaryRequest()).toContain("(none)");

  const messages = await conversation("long");
  expect(messages.slice(0, 2)).toEqual([
    { role: "user", content: CHECKPOINT_MARKER },
    { role: "assistant", content: `${SUMMARY} 1` },
  ]);
  expect(textOf(messages.at(-2))).toBe("the fourth message");
  expect(textOf(messages.at(-1))).toBe("You said: the fourth message");
  expect(JSON.stringify(messages)).not.toContain("one word");
  const prompt = mock.model.doStreamCalls.at(-1)?.prompt ?? [];
  expect(prompt.map((message) => message.role).slice(0, 3)).toEqual(["system", "user", "assistant"]);
  expect(JSON.stringify(prompt[1])).toContain(CHECKPOINT_MARKER);
  expect(prompt).toHaveLength(messages.length);

  for (const label of ["five", "six", "seven", "eight", "nine"]) await turn("long", long(label));
  expect(mock.model.doGenerateCalls.length).toBeGreaterThan(1);
  expect(summaryRequest()).toContain(`<previous-checkpoint>\\n${SUMMARY} `);
  const later = await conversation("long");
  expect(later.filter((message) => message.content === CHECKPOINT_MARKER)).toHaveLength(1);
  expect(later[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  expect(textOf(later.at(-1))).toContain("You said: nine");
});

test("a tool result that fills the window is compacted before the next model call of the same turn", async () => {
  await turn("tools", long("first"));
  const summariesBefore = mock.model.doGenerateCalls.length;

  const outputs = await turn("tools", 'call big {"size":9000}');
  expect(types(outputs)).toEqual([
    "message.user",
    "tool.call",
    "tool.result",
    "context.started",
    "context.settled",
    "turn.end",
  ]);
  expect(mock.model.doGenerateCalls).toHaveLength(summariesBefore + 1);
  const reply = outputs.at(-1) as { text: string };
  expect(reply.text).toContain("Tool said:");
  expect(reply.text).toContain("Truncated by teve");

  const messages = await conversation("tools");
  expect(messages[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  expect(messages.map((message) => message.role).slice(-3)).toEqual(["assistant", "tool", "assistant"]);
  expectPairedTools(messages);
  expect(JSON.stringify(messages).length).toBeLessThan(6_000);

  expect((await turn("tools", "and now?")).at(-1)).toEqual({ type: "turn.end", text: "You said: and now?" });
  expectPairedTools(await conversation("tools"));
});

test("compacting an active turn preserves the exact result and runs the tool once", async () => {
  await turn("fitting", long("first"));
  const outputs = await turn("fitting", 'call big {"size":4800}');
  expect(types(outputs)).toEqual([
    "message.user",
    "tool.call",
    "tool.result",
    "context.started",
    "context.settled",
    "turn.end",
  ]);
  expect(summaryRequest()).not.toContain("call big");
  const messages = await conversation("fitting");
  expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "user", "assistant", "tool", "assistant"]);
  const tool = messages.at(-2);
  expect(tool?.role === "tool" && tool.content[0]).toMatchObject({
    type: "tool-result",
    output: { type: "text", value: "y".repeat(4_800) },
  });
  expect(textOf(messages.at(-1))).toContain("y".repeat(4_800));
});

test("a truncated summary with text leaves the previous conversation intact", async () => {
  for (const label of ["one", "two", "three"]) await turn("partial", long(label));
  const before = await conversation("partial");
  const generate = mock.model.doGenerate;
  mock.model.doGenerate = async (options) => ({
    ...(await generate(options)),
    finishReason: { unified: "length", raw: undefined },
  });
  try {
    const outputs = await turn("partial", "the fourth message");
    expect(outputs.at(-1)).toMatchObject({ type: "turn.error", message: expect.stringContaining("incomplete summary") });
    const after = await conversation("partial");
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
    expect(after.some((message) => message.content === CHECKPOINT_MARKER)).toBe(false);
  } finally {
    mock.model.doGenerate = generate;
  }
});

test("a summary that fails fails the turn and leaves the conversation as it was", async () => {
  for (const label of ["one", "two", "three"]) await turn("failing", long(`${label} ${NO_SUMMARY}`));
  const before = await conversation("failing");

  const outputs = await turn("failing", "the fourth message");
  expect(types(outputs)).toEqual(["message.user", "context.started", "context.settled", "turn.error"]);
  expect(outputs.find((output) => output.type === "context.settled")).toMatchObject({
    outcome: "failed",
    message: "The model cannot summarize.",
  });
  expect(outputs.at(-1)).toEqual({ type: "turn.error", message: "The model cannot summarize." });

  const after = await conversation("failing");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after).toHaveLength(before.length + 1);
  expect(after.some((message) => message.content === CHECKPOINT_MARKER)).toBe(false);
});

test("a turn that a cancel stops keeps the conversation that it had before the turn compacted it", async () => {
  const ref = { agent: "compactor", session: "cancelled" };
  for (const label of ["one", "two", "three"]) await turn("cancelled", long(label));
  const before = await conversation("cancelled");

  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text: "hang" })) {
    outputs.push(output);
    if (output.type === "context.settled") expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  }
  expect(types(outputs)).toEqual(["message.user", "context.started", "context.settled", "turn.cancelled"]);

  const after = await conversation("cancelled");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after).toHaveLength(before.length + 2);
  expect(textOf(after.at(-2))).toBe("hang");
  expect(textOf(after.at(-1))).toBe("[The turn was cancelled before it finished.]");

  const next = await turn("cancelled", "and now?");
  expect(types(next)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
  expect(next.find((output) => output.type === "context.settled")).toMatchObject({ outcome: "completed", stage: "tail" });
  expect(next.at(-1)).toEqual({ type: "turn.end", text: "You said: and now?" });
  expect((await conversation("cancelled"))[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
});

test("an agent that turned compaction off sends every conversation whole", async () => {
  const summariesBefore = mock.model.doGenerateCalls.length;
  for (const label of ["one", "two", "three", "four", "five", "six"]) {
    expect(types(await turn("whole", long(label), "plain"))).toEqual(["message.user", "turn.end"]);
  }
  expect(await conversation("whole", "plain")).toHaveLength(12);
  expect(mock.model.doGenerateCalls).toHaveLength(summariesBefore);
});

test("afterTurnThreshold compacts after the turn settles using maxOutputTokens and reasoning", async () => {
  const summariesBefore = mock.model.doGenerateCalls.length;
  for (const label of ["one", "two", "three"]) {
    const out = await turn("after-turn", long(label), "after-turn");
    expect(types(out)).toEqual(["message.user", "turn.end"]);
  }

  const deadline = Date.now() + 5_000;
  let messages = await conversation("after-turn", "after-turn");
  while (messages[0]?.content !== CHECKPOINT_MARKER && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    messages = await conversation("after-turn", "after-turn");
  }

  expect(mock.model.doGenerateCalls.length).toBe(summariesBefore + 1);
  const summaryCall = mock.model.doGenerateCalls.at(-1);
  expect(summaryCall?.maxOutputTokens).toBe(2_048);
  expect(messages[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  expect(textOf(messages.at(-1))).toContain("You said: three");

  const next = await turn("after-turn", "the fourth message", "after-turn");
  expect(types(next)).toEqual(["message.user", "turn.end"]);
  expect(next.at(-1)).toEqual({ type: "turn.end", text: "You said: the fourth message" });
  expect(mock.model.doGenerateCalls.length).toBe(summariesBefore + 1);
});

test("a failed post-turn compaction does not fail the already-settled turn", async () => {
  const summariesBefore = mock.model.doGenerateCalls.length;
  for (const label of ["one", "two", "three"]) {
    const out = await turn("after-turn-fail", long(`${label} ${NO_SUMMARY}`), "after-turn");
    expect(types(out)).toEqual(["message.user", "turn.end"]);
  }

  const deadline = Date.now() + 5_000;
  while (mock.model.doGenerateCalls.length === summariesBefore && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(mock.model.doGenerateCalls.length).toBe(summariesBefore + 1);

  const after = await conversation("after-turn-fail", "after-turn");
  expect(after).toHaveLength(6);
  expect(after.some((message) => message.content === CHECKPOINT_MARKER)).toBe(false);
});

test("dense identifiers trigger compaction earlier than prose of the same size", async () => {
  const prose = await turn("prose-usage", "word ".repeat(520));
  const dense = await turn("dense-usage", "ab34c".repeat(520));
  expect(types(prose)).not.toContain("context.started");
  expect(types(dense)).toContain("context.started");
  expect(dense.at(-1)?.type).toBe("turn.end");
});

test("direct compaction waits for the checkpoint and makes no turn model call", async () => {
  const ref = { agent: "compactor", session: "manual" };
  await turn(ref.session, "a short message");
  const streams = mock.model.doStreamCalls.length;
  const summaries = mock.model.doGenerateCalls.length;
  await compactSession(client, ref);
  expect(mock.model.doGenerateCalls).toHaveLength(summaries + 1);
  expect(mock.model.doStreamCalls).toHaveLength(streams);
  expect((await conversation(ref.session))[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  expect(summaryRequest()).toContain("a short message");
  expect(types(await turn(ref.session, "next"))).toEqual(["message.user", "turn.end"]);
});

test("manual compaction respects disabled compaction and does not create missing sessions", async () => {
  const ref = { agent: "plain", session: "manual-disabled" };
  await expect(compactSession(client, ref)).rejects.toThrow();
  await turn(ref.session, "keep this", ref.agent);
  const before = await getMessages(client, ref);
  const count = mock.model.doGenerateCalls.length;
  await compactSession(client, ref);
  expect(await getMessages(client, ref)).toEqual(before);
  expect(mock.model.doGenerateCalls).toHaveLength(count);
});

test("the direct client observes a failed compaction without losing history", async () => {
  const ref = { agent: "compactor", session: "manual-failed" };
  await turn(ref.session, NO_SUMMARY);
  const before = await getMessages(client, ref);
  await expect(compactSession(client, ref)).rejects.toMatchObject({ cause: { type: "CompactionFailed" } });
  expect(await getMessages(client, ref)).toEqual(before);
});

test("manual compaction binds the owner's subject and tenant even between turns", async () => {
  const ref = { agent: "compactor", session: "manual-owner" };
  const auth = { authenticator: "test", principalType: "user", principalId: "owner", subject: "first", attributes: { tenant: "a" } };
  for await (const _ of sendMessage(client, { ...ref, auth, text: "private" })) {
  }
  const count = mock.model.doGenerateCalls.length;
  for (const caller of [null, { ...auth, subject: "other" }, { ...auth, attributes: { tenant: "b" } }]) {
    await expect(compactSession(client, { ...ref, auth: caller })).rejects.toMatchObject({ cause: { type: "InteractionForbidden" } });
  }
  const { events } = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  expect(events?.some((event) =>
    event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.name === COMPACT_UPDATE)).toBe(false);
  expect(mock.model.doGenerateCalls).toHaveLength(count);
  await compactSession(client, { ...ref, auth });
  expect(mock.model.doGenerateCalls).toHaveLength(count + 1);
});
