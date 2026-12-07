import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cancelTurn, EVENTS_QUERY, getMessages, READ_FROM_QUERY, rewindSession, type SessionOutput, sendMessage, sessionWorkflowId,
  turnIdOf,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  DEFAULT_TASK_QUEUE, type EventsPage, MESSAGE_UPDATE, type MessageInput, SESSION_WORKFLOW, type SessionInput, type TurnOutcome,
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
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path" as const, path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=40"],
    },
  });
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

const ref = (session: string) => ({ agent: "waiter", session });
const handleOf = (session: string) => client.workflow.getHandle(sessionWorkflowId(ref(session)));

async function turn(session: string, text: string, deliveryId?: string, onToolCall?: () => Promise<unknown>) {
  const outputs: SessionOutput[] = [];
  let called = false;
  for await (const output of sendMessage(client, { ...ref(session), text, ...(deliveryId !== undefined && { deliveryId }) })) {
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
const lastPrompt = () => JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt);
const unavailable = { cause: { type: "RewindUnavailable" } };

test("a rewind removes a message and what followed it, and the next message continues from there", async () => {
  await turn("edit", "first", "m1");
  await turn("edit", "second", "m2");
  await turn("edit", "third", "m3");

  await rewindSession(client, { ...ref("edit"), messageId: "m2" });

  expect(await getMessages(client, ref("edit"))).toEqual([
    { role: "user", content: "first" },
    expect.objectContaining({ role: "assistant" }),
  ]);
  expect(await contextEvents("edit")).toEqual([
    { type: "context.started", changeId: expect.any(String), kind: "rewind", messageId: "m2" },
    { type: "context.settled", changeId: expect.any(String), kind: "rewind", outcome: "completed" },
  ]);

  expect((await turn("edit", "second, edited", "m2-edited")).at(-1)).toEqual({ type: "turn.end", text: "You said: second, edited" });
  expect(lastPrompt()).toContain("first");
  expect(lastPrompt()).not.toContain("third");

  // The removed messages are gone, so their IDs no longer name a place in the conversation.
  await expect(rewindSession(client, { ...ref("edit"), messageId: "m3" })).rejects.toMatchObject(unavailable);
  await expect(rewindSession(client, { ...ref("edit"), messageId: "never-sent" })).rejects.toMatchObject(unavailable);
  await rewindSession(client, { ...ref("edit"), messageId: "m1" });
  expect(await getMessages(client, ref("edit"))).toEqual([]);
});

test("a rewind stops the turn that runs and removes its message", async () => {
  await turn("running", "before", "kept");

  const outputs = await turn("running", 'call sleep {"seconds":600}', "stopped", () =>
    rewindSession(client, { ...ref("running"), messageId: "stopped" }));

  expect(outputs.at(-1)).toEqual({ type: "turn.cancelled", id: expect.any(String) });
  expect(await getMessages(client, ref("running"))).toEqual([
    { role: "user", content: "before" },
    expect.objectContaining({ role: "assistant" }),
  ]);
  expect((await contextEvents("running"))[0]).toMatchObject({ kind: "rewind", changeId: (outputs.at(-1) as { id: string }).id });
  expect((await turn("running", "after")).at(-1)).toEqual({ type: "turn.end", text: "You said: after" });
});

test("a rewind reaches an entry of a message's history, and a rewind to the message keeps the history", async () => {
  const send = (id: string, text: string, history?: MessageInput["history"]) =>
    handleOf("resumed").executeUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      updateId: id, args: [{ id, text, ...(history !== undefined && { history }) }],
    });
  await client.workflow.start(SESSION_WORKFLOW, {
    workflowId: sessionWorkflowId(ref("resumed")), taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: "waiter" }],
  });
  await send("new-1", "third", [
    { id: "old-1", role: "user", text: "first" },
    { id: "old-2", role: "assistant", text: "You said: first" },
    { id: "old-3", role: "user", text: "second" },
    { id: "old-4", role: "assistant", text: "You said: second" },
  ]);

  await rewindSession(client, { ...ref("resumed"), messageId: "new-1" });
  expect((await getMessages(client, ref("resumed"))).map(({ content }) => content)).toEqual([
    "first", "You said: first", "second", "You said: second",
  ]);

  await rewindSession(client, { ...ref("resumed"), messageId: "old-3" });
  expect((await getMessages(client, ref("resumed"))).map(({ content }) => content)).toEqual(["first", "You said: first"]);
  expect(await send("new-2", "second, edited")).toEqual({ type: "reply", text: "You said: second, edited" });

  // History that repeats an ID of the conversation does not move that ID's place.
  await send("new-3", "third", [{ id: "old-1", role: "user", text: "first, again" }]);
  await rewindSession(client, { ...ref("resumed"), messageId: "old-1" });
  expect(await getMessages(client, ref("resumed"))).toEqual([]);
});

test("the client names the read Queries and the turn IDs that a direct caller depends on", () => {
  expect([EVENTS_QUERY, READ_FROM_QUERY, turnIdOf(3)]).toEqual(["events", "readFrom", "turn_3"]);
});

test("a rewind that the session refuses leaves the running turn alone", async () => {
  const outputs = await turn("refused", 'call sleep {"seconds":600}', "sleeping", async () => {
    await expect(rewindSession(client, { ...ref("refused"), messageId: "never-sent" })).rejects.toMatchObject(unavailable);
    await expect(rewindSession(client, { ...ref("refused"), messageId: "x".repeat(257) })).rejects.toMatchObject({
      cause: { message: expect.stringContaining("at most 256 characters") },
    });
    expect((await handleOf("refused").describe()).status.name).toBe("RUNNING");
    expect(await contextEvents("refused")).toEqual([]);
    await cancelTurn(client, ref("refused"));
  });
  expect(outputs.at(-1)).toEqual({ type: "turn.cancelled", id: expect.any(String) });
  expect(JSON.stringify(await getMessages(client, ref("refused")))).toContain("sleep");
});

test("a rewind reaches a message from before a Continue-As-New", async () => {
  const runs = new Set<string>();
  for (let index = 0; index < 12; index++) {
    await turn("long", `message ${index}`, `long-${index}`);
    runs.add((await handleOf("long").describe()).runId);
  }
  expect(runs.size).toBeGreaterThan(1);
  const started = (await handleOf("long").fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
  const [input] = (started?.input?.payloads ?? []).map((payload) => defaultPayloadConverter.fromPayload<SessionInput>(payload));
  expect(input?.carried?.marks).toContainEqual(["long-1", 2]);

  await rewindSession(client, { ...ref("long"), messageId: "long-1" });

  expect(await getMessages(client, ref("long"))).toEqual([
    { role: "user", content: "message 0" },
    expect.objectContaining({ role: "assistant" }),
  ]);
});
