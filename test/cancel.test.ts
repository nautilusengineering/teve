import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  answerQuestion,
  cancelTurn,
  getMessages,
  type SessionOutput,
  type SessionRef,
  sendMessage,
  sessionStreamOffset,
  sessionWorkflowId,
  streamTurn,
  submitMessage,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { OPEN_QUESTION_QUERY } from "../src/types.js";
import { AgentRegistry, type ChannelHandler, createChannelHandler, createTeveWorker } from "../src/worker.js";
import type { Inbound, PlatformCall } from "./fixtures/project/lib/chat-adapter.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let handler: ChannelHandler;
const uninterruptible = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  copyFileSync(
    new URL("./fixtures/claude-project/agents/coder/tools/abortable.ts", import.meta.url),
    path.join(root, "agents/waiter/tools/abortable.ts")
  );
  Object.assign(globalThis, { [Symbol.for("teve.test.uninterruptible")]: uninterruptible });
  writeFileSync(path.join(root, "agents/waiter/tools/uninterruptible.ts"), `
    import { defineTool } from "@nautilusengineering/teve";
    export default defineTool({
      description: "Hold the activity until the test releases it.",
      inputSchema: {},
      async execute() {
        const gate = globalThis[Symbol.for("teve.test.uninterruptible")];
        gate.started.resolve();
        await gate.release.promise;
        return "finished";
      },
    });
  `);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  handler = createChannelHandler({ registry, client });
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
  Reflect.deleteProperty(globalThis, Symbol.for("teve.test.uninterruptible"));
});

const LONG_SLEEP = 'call sleep {"seconds":600}';
const CANCELLED_CALL = "The turn was cancelled before this call finished.";
const CANCELLED_TURN = { role: "user", content: "[The turn was cancelled before it finished.]" };
const COLORS = {
  question: "Which color?",
  options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ],
};
const ASK_COLORS = `call ask_question ${JSON.stringify(COLORS)}`;
const events = (outputs: SessionOutput[]) => outputs.filter((output) => output.type !== "text.delta");

async function turn(session: string, text: string, onToolCall?: () => Promise<unknown>) {
  const outputs: SessionOutput[] = [];
  let called = false;
  for await (const output of sendMessage(client, { agent: "waiter", session, text })) {
    outputs.push(output);
    if (output.type === "tool.call" && !called && onToolCall !== undefined) {
      called = true;
      await onToolCall();
    }
  }
  return events(outputs);
}

test("a cancel stops the turn that runs, and the session takes the next message", async () => {
  const ref = { agent: "waiter", session: "stop" };
  const modelCalls = mock.model.doStreamCalls.length;
  const started = Date.now();

  const outputs = await turn("stop", LONG_SLEEP, async () => {
    expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  });

  expect(Date.now() - started).toBeLessThan(30_000);
  expect(outputs.at(-1)).toEqual({ type: "turn.cancelled", id: expect.any(String) });
  expect(outputs.map((output) => output.type)).not.toContain("turn.end");
  expect(mock.model.doStreamCalls.length).toBe(modelCalls + 1);

  expect((await turn("stop", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
  const conversation = await getMessages(client, ref);
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
  expect(JSON.stringify(conversation[1])).toContain('"toolName":"sleep"');
  expect(JSON.stringify(conversation[2])).toContain(CANCELLED_CALL);
});

test("a cancel stops a model call that runs, and the next turn reads that the message was cancelled", async () => {
  const ref = { agent: "waiter", session: "model-call" };
  const outputs: SessionOutput[] = [];
  const started = Date.now();
  let cancelled = false;
  for await (const output of sendMessage(client, { ...ref, text: "hang" })) {
    outputs.push(output);
    if (output.type === "text.delta" && !cancelled) {
      cancelled = true;
      expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
    }
  }

  expect(Date.now() - started).toBeLessThan(20_000);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(await getMessages(client, ref)).toEqual([{ role: "user", content: "hang" }, CANCELLED_TURN]);

  const next: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text: "hello" })) next.push(output);
  const text = next.flatMap((output) => (output.type === "text.delta" ? [output.text] : [])).join("");
  expect(text).toBe("You said: hello");
  const prompt = mock.model.doStreamCalls.at(-1)!.prompt.filter((message) => message.role !== "system");
  expect(prompt.map((message) => JSON.stringify(message.content))).toEqual([
    expect.stringContaining("hang"),
    expect.stringContaining(CANCELLED_TURN.content),
    expect.stringContaining("hello"),
  ]);
});

test("a message that joined the turn stays in the conversation when a cancel stops the model call that read it", async () => {
  const ref = { agent: "waiter", session: "joined" };
  let second: Promise<unknown> | undefined;
  await turn("joined", LONG_SLEEP, async () => {
    second = (async () => {
      let cancelled = false;
      for await (const output of sendMessage(client, { ...ref, text: "hang" })) {
        if (output.type === "text.delta" && !cancelled) {
          cancelled = true;
          await cancelTurn(client, ref);
        }
      }
    })();
    await second;
  });

  const conversation = await getMessages(client, ref);
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "user"]);
  expect(conversation.slice(-2)).toEqual([{ role: "user", content: "hang" }, CANCELLED_TURN]);
});

const accepted = async (ref: SessionRef, updateId: string) =>
  (await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory()).events?.some((event) =>
    event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.meta?.updateId === updateId) ?? false;

test("a message that no model call read when a cancel stops the turn starts the next turn", async () => {
  const ref = { agent: "waiter", session: "unread" };
  const marker = path.join(root, "unread-abort");
  const modelCalls = mock.model.doStreamCalls.length;
  const first = turn(ref.session, `call abortable ${JSON.stringify({ marker })}`);
  await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true);
  const outputs: SessionOutput[] = [];
  const second = (async () => {
    for await (const output of sendMessage(client, { ...ref, text: "and after that?", deliveryId: "unread-1" })) outputs.push(output);
  })();
  await expect.poll(() => accepted(ref, "unread-1"), { timeout: 10_000 }).toBe(true);
  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });

  const stopped = await first;
  expect(stopped.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(stopped).not.toContainEqual(expect.objectContaining({ id: "unread-1" }));
  await second;
  expect(events(outputs)[0]).toEqual({ type: "message.user", text: "and after that?", id: "unread-1" });
  expect(events(outputs).at(-1)).toEqual({ type: "turn.end", text: "You said: and after that?" });
  expect(mock.model.doStreamCalls.length).toBe(modelCalls + 2);
  const conversation = await getMessages(client, ref);
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
  expect(JSON.stringify(conversation[2])).toContain(CANCELLED_CALL);
  expect(conversation[3]).toEqual({ role: "user", content: "and after that?" });
});

test("an admitted message that no model call read when a cancel stops the turn is read from its own turn", async () => {
  const ref = { agent: "waiter", session: "unread-admitted" };
  const marker = path.join(root, "unread-admitted-abort");
  const first = turn(ref.session, `call abortable ${JSON.stringify({ marker })}`);
  await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true);
  const offset = await sessionStreamOffset(client, ref);
  const { deliveryId } = await submitMessage(client, { ...ref, text: "one more thing" });
  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  expect((await first).at(-1)).toMatchObject({ type: "turn.cancelled" });

  const read: SessionOutput[] = [];
  for await (const output of streamTurn(client, ref, offset, deliveryId)) read.push(output);
  expect(events(read)[0]).toEqual({ type: "message.user", text: "one more thing", id: deliveryId });
  expect(events(read).at(-1)).toEqual({ type: "turn.end", text: "You said: one more thing" });
  const conversation = await getMessages(client, ref);
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
  expect(conversation[3]).toEqual({ role: "user", content: "one more thing" });
});

test("a cancel does nothing for another turn, for no turn, and for a session at rest", async () => {
  const ref = { agent: "waiter", session: "guard" };
  const outputs = await turn("guard", LONG_SLEEP, async () => {
    expect(await cancelTurn(client, { ...ref, turnId: "turn_7" })).toEqual({ status: "no_active_turn" });
    expect(await cancelTurn(client, { ...ref, turnId: null })).toEqual({ status: "no_active_turn" });
    expect(await cancelTurn(client, { ...ref, turnId: "turn_0" })).toEqual({ status: "accepted" });
  });
  expect(outputs.filter((output) => output.type === "turn.cancelled")).toHaveLength(1);

  expect(await cancelTurn(client, ref)).toEqual({ status: "no_active_turn" });
  expect((await turn("guard", "still here")).at(-1)).toEqual({ type: "turn.end", text: "You said: still here" });
});

test("a turn that a cancel stops keeps its steps, with the message that joined it", async () => {
  const ref = { agent: "waiter", session: "steps" };
  let second: Promise<SessionOutput[]> | undefined;

  const first = await turn("steps", LONG_SLEEP, async () => {
    second = turn("steps", 'call sleep {"seconds":601}', () => cancelTurn(client, ref));
    await second;
  });

  expect(first.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect((await (second as Promise<SessionOutput[]>)).at(-1)).toMatchObject({ type: "turn.cancelled" });
  const conversation = await getMessages(client, ref);
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant", "tool"]);
  expect(JSON.stringify(conversation[2])).toContain("Stopped early because a new message arrived.");
  expect(conversation[3]).toEqual({ role: "user", content: 'call sleep {"seconds":601}' });
  expect(JSON.stringify(conversation[5])).toContain(CANCELLED_CALL);
});

test("a cancel withdraws the question that the turn waits on", async () => {
  const ref = { agent: "waiter", session: "question" };
  const asked = (await turn("question", ASK_COLORS)).at(-1) as Extract<SessionOutput, { type: "question.asked" }>;
  expect(asked.type).toBe("question.asked");
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  expect(await handle.query(OPEN_QUESTION_QUERY)).toBe(asked.callId);

  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });

  await expect.poll(() => handle.query(OPEN_QUESTION_QUERY)).toBeNull();
  const answer = (async () => {
    for await (const _ of answerQuestion(client, { ...ref, callId: asked.callId, answer: "Blue" })) {
    }
  })();
  await expect(answer).rejects.toThrow("No question with this ID waits for an answer.");
  expect((await turn("question", "next")).at(-1)).toEqual({ type: "turn.end", text: "You said: next" });
});

const CALLS = Symbol.for("teve.test.platform-calls");
const calls: PlatformCall[] = ((globalThis as typeof globalThis & { [CALLS]?: PlatformCall[] })[CALLS] ??= []);
const callsIn = (thread: string) => calls.filter((call) => call.threadId === thread);
const shown = (thread: string) => {
  const messages = new Map<string, unknown>();
  for (const call of callsIn(thread)) {
    if (call.method === "postMessage" || call.method === "editMessage") messages.set(call.messageId as string, call.body);
  }
  return [...messages.values()].map((body) => (body as { markdown?: string }).markdown ?? body);
};
const webhook = async (body: Inbound) => {
  const response = await handler(new Request("http://localhost/eve/v1/test", { method: "POST", body: JSON.stringify(body) }));
  expect(response?.status).toBe(200);
  await handler.settled();
};

test("a cancel ends the delivery to a chat thread, and the thread takes the next message", async () => {
  const ref = { agent: "waiter", session: "chat:test:cancel-1" };
  await webhook({ kind: "message", thread: "test:cancel-1", id: "c-1", text: LONG_SLEEP });
  await expect.poll(() => callsIn("test:cancel-1").length, { timeout: 20_000 }).toBeGreaterThan(1);

  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  await webhook({ kind: "message", thread: "test:cancel-1", id: "c-2", text: "after the cancel" });

  await expect.poll(() => shown("test:cancel-1").at(-1), { timeout: 20_000 }).toBe("You said: after the cancel");
  expect(JSON.stringify(await getMessages(client, ref))).toContain(CANCELLED_CALL);
});

test("a cancel of a turn that waits on a question reaches the chat thread", async () => {
  const ref = { agent: "waiter", session: "chat:test:cancel-2" };
  await webhook({ kind: "message", thread: "test:cancel-2", id: "q-1", text: ASK_COLORS });
  const cardOf = () => callsIn("test:cancel-2").find((call) => (call.body as { card?: unknown } | undefined)?.card !== undefined);
  await expect.poll(cardOf, { timeout: 20_000 }).toBeDefined();
  const before = callsIn("test:cancel-2").length;

  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });

  await expect.poll(() => callsIn("test:cancel-2").length, { timeout: 20_000 }).toBeGreaterThan(before);
  const retired = callsIn("test:cancel-2").at(-1) as PlatformCall;
  expect(retired.method).toBe("editMessage");
  expect(JSON.stringify(retired.body)).toContain("No longer needed");
  expect(JSON.stringify(retired.body)).not.toContain("eve_input:");
  await webhook({ kind: "message", thread: "test:cancel-2", id: "q-2", text: "next" });
  await expect.poll(() => shown("test:cancel-2").at(-1), { timeout: 20_000 }).toBe("You said: next");
});

test("a cancel reaches the signal of an unsandboxed native tool", async () => {
  const ref = { agent: "waiter", session: "abortable-tool" };
  const marker = path.join(root, "native-abort");
  const pending = turn(ref.session, `call abortable ${JSON.stringify({ marker })}`);
  await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true);
  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  expect((await pending).at(-1)).toMatchObject({ type: "turn.cancelled" });
  await expect.poll(() => readFileSync(marker, "utf8"), { timeout: 20_000 }).toBe("aborted");
  expect((await turn(ref.session, "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("an unsandboxed tool that ignores abort does not hold the cancelled turn open", async () => {
  const ref = { agent: "waiter", session: "uninterruptible-tool" };
  let outputs: SessionOutput[] | undefined;
  const pending = turn(ref.session, "call uninterruptible {}").then((result) => { outputs = result; });
  try {
    await uninterruptible.started.promise;
    expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
    await expect.poll(() => outputs?.at(-1), { timeout: 5_000 }).toMatchObject({ type: "turn.cancelled" });
    const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
    const scheduled = history.events?.map((event) => event.activityTaskScheduledEventAttributes)
      .find((activity) => activity?.activityType?.name === "runTool");
    expect(scheduled?.heartbeatTimeout?.seconds?.toString()).toBe("60");
  } finally {
    uninterruptible.release.resolve();
    await pending;
  }
});

test("questions from the same model step can each be answered", async () => {
  const ref = { agent: "waiter", session: "parallel-questions" };
  const questions = [["ask_question", COLORS], ["ask_question", { ...COLORS, question: "Which other color?" }]];
  const asked = (await turn(ref.session, `parallel ${JSON.stringify(questions)}`)).at(-1);
  if (asked?.type !== "question.asked") throw new Error("The first question did not open.");
  const answer = async (callId: string, value: string) => {
    const outputs: SessionOutput[] = [];
    for await (const output of answerQuestion(client, { ...ref, callId, answer: value })) outputs.push(output);
    return outputs.at(-1);
  };
  const next = await answer(asked.callId, "Red");
  if (next?.type !== "question.asked") throw new Error("The second question did not open.");
  expect(next.callId).not.toBe(asked.callId);
  expect(new Set([asked.question.prompt, next.question.prompt])).toEqual(
    new Set(["Which color?", "Which other color?"]),
  );
  expect(await answer(next.callId, "Blue")).toMatchObject({ type: "turn.end" });
});
