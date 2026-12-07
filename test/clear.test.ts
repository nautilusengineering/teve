import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  answerQuestion,
  cancelTurn,
  clearSession,
  EVENTS_QUERY as CLIENT_EVENTS_QUERY,
  READ_FROM_QUERY,
  turnIdOf,
  getMessages,
  type SessionOutput,
  sendMessage,
  sessionWorkflowId,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  CLEAR_UPDATE,
  EVENTS_QUERY,
  type EventsPage,
  MESSAGE_UPDATE,
  type MessageInput,
  OPEN_QUESTION_QUERY,
  type TurnOutcome,
} from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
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

const LONG_SLEEP = 'call sleep {"seconds":600}';
const ASK = `call ask_question ${JSON.stringify({
  question: "Which color?",
  options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ],
})}`;
const ref = (session: string) => ({ agent: "waiter", session });
const handleOf = (session: string) => client.workflow.getHandle(sessionWorkflowId(ref(session)));

async function turn(session: string, text: string, onToolCall?: () => Promise<unknown>) {
  const outputs: SessionOutput[] = [];
  let called = false;
  for await (const output of sendMessage(client, { ...ref(session), text })) {
    outputs.push(output);
    if (output.type === "tool.call" && !called && onToolCall !== undefined) {
      called = true;
      await onToolCall();
    }
  }
  return outputs.filter((output) => output.type !== "text.delta");
}

const contextEvents = async (session: string) =>
  (await handleOf(session).query<EventsPage, [number]>(EVENTS_QUERY, 0)).events
    .map(([, { at: _at, ...event }]) => event)
    .filter((event) => event.type === "context.started" || event.type === "context.settled");
const lastPromptRoles = () => (mock.model.doStreamCalls.at(-1)?.prompt ?? []).map((message) => message.role);

test("a clear removes the conversation, and the session continues with no earlier message", async () => {
  await turn("rest", "first");
  await turn("rest", "second");
  expect(lastPromptRoles()).toEqual(["system", "user", "assistant", "user"]);
  const { runId } = await handleOf("rest").describe();

  await clearSession(client, ref("rest"));

  expect(await getMessages(client, ref("rest"))).toEqual([]);
  expect(await contextEvents("rest")).toEqual([
    { type: "context.started", changeId: expect.any(String), kind: "clear" },
    { type: "context.settled", changeId: expect.any(String), kind: "clear", outcome: "completed" },
  ]);

  expect((await turn("rest", "third")).at(-1)).toEqual({ type: "turn.end", text: "You said: third" });
  expect(lastPromptRoles()).toEqual(["system", "user"]);
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt)).not.toContain("first");
  expect(await getMessages(client, ref("rest"))).toEqual([
    { role: "user", content: "third" },
    expect.objectContaining({ role: "assistant" }),
  ]);
  expect((await handleOf("rest").describe()).runId).toBe(runId);
});

test("a clear stops the turn that runs, and the turn leaves nothing behind", async () => {
  const started = Date.now();
  await turn("running", "before");

  const outputs = await turn("running", LONG_SLEEP, () => clearSession(client, ref("running")));

  expect(Date.now() - started).toBeLessThan(30_000);
  expect(outputs.at(-1)).toEqual({ type: "turn.cancelled", id: expect.any(String), clear: true });
  expect(await getMessages(client, ref("running"))).toEqual([]);
  const changes = await contextEvents("running");
  expect(changes.map((event) => [event.type, event.kind])).toEqual([
    ["context.started", "clear"],
    ["context.settled", "clear"],
  ]);
  expect(changes[0]?.changeId).toBe((outputs.at(-1) as { id: string }).id);

  expect((await turn("running", "after")).at(-1)).toEqual({ type: "turn.end", text: "You said: after" });
  expect(lastPromptRoles()).toEqual(["system", "user"]);
});

test("a clear withdraws the question that the turn waits on", async () => {
  const asked = (await turn("question", ASK)).at(-1) as Extract<SessionOutput, { type: "question.asked" }>;
  expect(asked.type).toBe("question.asked");
  expect(await handleOf("question").query(OPEN_QUESTION_QUERY)).toBe(asked.callId);

  await clearSession(client, ref("question"));

  expect(await handleOf("question").query(OPEN_QUESTION_QUERY)).toBeNull();
  expect(await getMessages(client, ref("question"))).toEqual([]);
  const answer = (async () => {
    for await (const _ of answerQuestion(client, { ...ref("question"), callId: asked.callId, answer: "Blue" })) {
    }
  })();
  await expect(answer).rejects.toThrow("No question with this ID waits for an answer.");
});

test("a message that waits for a turn of its own stays, and its turn starts with no earlier message", async () => {
  await turn("queued", "before");
  let queued: Promise<TurnOutcome> | undefined;

  await turn("queued", LONG_SLEEP, async () => {
    const update = await handleOf("queued").startUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [{ id: "queued-1", text: "waiting", turnPolicy: "queue" }],
      updateId: "queued-1",
      waitForStage: "ACCEPTED",
    });
    queued = update.result();
    await clearSession(client, ref("queued"));
  });

  expect(await queued).toEqual({ type: "reply", text: "You said: waiting" });
  expect(lastPromptRoles()).toEqual(["system", "user"]);
  expect(await getMessages(client, ref("queued"))).toEqual([
    { role: "user", content: "waiting" },
    expect.objectContaining({ role: "assistant" }),
  ]);
});

test("a cancel that arrives while a clear stops the turn does nothing, and the clear finishes", async () => {
  const outputs: SessionOutput[] = [];
  let cancel: unknown;
  for await (const output of sendMessage(client, { ...ref("both"), text: "hang" })) {
    outputs.push(output);
    if (output.type !== "text.delta" || cancel !== undefined) continue;
    const clear = await handleOf("both").startUpdate<void, []>(CLEAR_UPDATE, { waitForStage: "ACCEPTED" });
    try {
      cancel = await cancelTurn(client, ref("both"));
    } finally {
      await clear.result();
    }
  }

  expect(cancel).toEqual({ status: "accepted" });
  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled", clear: true });
  expect(await getMessages(client, ref("both"))).toEqual([]);
});

test("a clear of a session that does not run fails", async () => {
  await expect(clearSession(client, ref("never-started"))).rejects.toThrow();
});

test("the client names the read Queries and the turn IDs that a direct caller depends on", () => {
  expect([CLIENT_EVENTS_QUERY, READ_FROM_QUERY, turnIdOf(3)]).toEqual(["events", "readFrom", "turn_3"]);
});
