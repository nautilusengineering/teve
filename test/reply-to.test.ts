import { rmSync } from "node:fs";
import { type Client, WithStartWorkflowOperation, WorkflowNotFoundError } from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  answerQuestion,
  getMessages,
  type MessageInput,
  type ReplyTo,
  type SessionOutput,
  type SessionRef,
  sendMessage,
  sessionWorkflowId,
  type TurnOutcome,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { DEFAULT_TASK_QUEUE, MESSAGE_UPDATE, OPEN_QUESTION_QUERY, SESSION_WORKFLOW } from "../src/types.js";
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
  root = copyFixture("reply-to");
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

const events = (outputs: SessionOutput[]) => outputs.filter((output) => output.type !== "text.delta");

const turn = async (options: Parameters<typeof sendMessage>[1]) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, options)) outputs.push(output);
  return events(outputs);
};

const post = async (ref: SessionRef, message: MessageInput) =>
  await client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
    args: [message],
    updateId: message.id,
    waitForStage: "ACCEPTED",
    startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
      workflowId: sessionWorkflowId(ref),
      taskQueue: DEFAULT_TASK_QUEUE,
      args: [{ agent: ref.agent }],
      workflowIdConflictPolicy: "USE_EXISTING",
    }),
  });

const said = async (ref: SessionRef) => {
  const messages = await getMessages(client, ref).catch(() => []);
  return messages.map((message) => {
    const { content } = message;
    const text =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
    return `${message.role}: ${text}`;
  });
};

const started = async (ref: SessionRef) =>
  await client.workflow
    .getHandle(sessionWorkflowId(ref))
    .describe()
    .then(
      () => true,
      (error: unknown) => {
        if (error instanceof WorkflowNotFoundError) return false;
        throw error;
      }
    );

const COLORS = {
  question: "Which color?",
  options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ],
};
const askColor = `call ask_question ${JSON.stringify(COLORS)}`;

const ask = async (session: string) => {
  const asked = (await turn({ agent: "main", session, text: askColor })).at(-1);
  if (asked?.type !== "question.asked") throw new Error(`The turn stopped at ${asked?.type}, not at a question.`);
  return asked.callId;
};

const answer = async (session: string, callId: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of answerQuestion(client, { agent: "main", session, callId, answer: text })) outputs.push(output);
  return events(outputs);
};

const openQuestion = (session: string) =>
  client.workflow.getHandle(sessionWorkflowId({ agent: "main", session })).query<string | null>(OPEN_QUESTION_QUERY);

test("the answer of a message with replyTo goes to the other session, which starts for it", async () => {
  const main = { agent: "main", session: "answer" };

  const outputs = await turn({ agent: "worker", session: "run-answer", text: "say The build is red.", replyTo: main });

  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "The build is red." });
  await expect
    .poll(() => said(main), { timeout: 15_000 })
    .toEqual(["user: The build is red.", "assistant: You said: The build is red."]);
});

test("a turn that ends with no_reply sends nothing", async () => {
  const main = { agent: "main", session: "quiet" };
  const run = { agent: "worker", session: "run-quiet" };

  const outputs = await turn({ ...run, text: 'call no_reply {"reason":"nothing new"}', replyTo: main });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });

  // A session sends an answer before it takes its next message. So when a second turn has ended, the first
  // one has sent what it had to send.
  await turn({ ...run, text: "hello" });
  expect(await started(main)).toBe(false);
});

test("a turn that fails sends the reason, and the texts and the context of replyTo make the message", async () => {
  const main = { agent: "main", session: "shaped" };
  const run = { agent: "worker", session: "run-shaped" };
  const replyTo: ReplyTo = {
    ...main,
    context: ["The next message is the result of a background run. No person wrote it."],
    text: { reply: "<result>\n{text}\n</result>", error: "<failed>{text}</failed>" },
  };

  expect((await turn({ ...run, text: "fail", replyTo })).at(-1)).toEqual({ type: "turn.error", message: "The model is down." });
  await turn({ ...run, text: "say It costs $& more.", replyTo });

  await expect
    .poll(() => said(main), { timeout: 15_000 })
    .toEqual([
      "user: The next message is the result of a background run. No person wrote it.",
      "user: <failed>The model is down.</failed>",
      "assistant: You said: <failed>The model is down.</failed>",
      "user: The next message is the result of a background run. No person wrote it.",
      "user: <result>\nIt costs $& more.\n</result>",
      "assistant: You said: <result>\nIt costs $& more.\n</result>",
    ]);
});

test("without a text for an error, a turn that fails sends a sentence with the reason", async () => {
  const main = { agent: "main", session: "plain-error" };

  await turn({ agent: "worker", session: "run-plain-error", text: "fail", replyTo: main });

  await expect.poll(async () => (await said(main))[0], { timeout: 15_000 }).toBe("user: The turn failed: The model is down.");
});

test("the message that carries an answer has the sender and the schedule that replyTo names", async () => {
  const main = { agent: "main", session: "sender" };
  const run = { agent: "worker", session: "run-sender" };
  const auth = { principalId: "user-7", principalType: "user", authenticator: "test", attributes: {} };

  await turn({ ...run, text: "say call who_called {}", replyTo: { ...main, auth } });
  await expect.poll(async () => (await said(main)).at(-1), { timeout: 15_000 }).toContain('"sender":"user-7"');

  await turn({ ...run, text: `say ${askColor}`, replyTo: { ...main, schedule: { definition: "tasks", instance: "nightly" } } });
  await expect.poll(async () => (await said(main)).at(-1), { timeout: 15_000 }).toContain('"status":"unavailable"');
  expect(await openQuestion("sender")).toBeNull();

  await turn({ ...run, text: "say call who_called {}", replyTo: main });
  await expect.poll(async () => (await said(main)).at(-1), { timeout: 15_000 }).toContain('"sender":null');
});

test("a message with the idle policy waits for a question, and is no answer to it", async () => {
  const main = { agent: "main", session: "asks" };
  const callId = await ask("asks");

  const later = await post(main, { id: "idle-asks", text: "The nightly run found two failures.", turnPolicy: "idle" });
  expect(await openQuestion("asks")).toBe(callId);

  expect(await answer("asks", callId, "Blue")).toEqual([
    { type: "tool.result", callId, tool: "ask_question", output: { answer: "Blue", status: "answered" } },
    { type: "turn.end", text: 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}' },
  ]);
  expect(await later.result()).toEqual({ type: "reply", text: "You said: The nightly run found two failures." });
});

test("an answer for a session whose turn waits for a person arrives when that turn has ended", async () => {
  const main = { agent: "main", session: "busy" };
  const run = { agent: "worker", session: "run-busy" };
  const callId = await ask("busy");

  await turn({ ...run, text: "say Two tests fail.", replyTo: main });
  await turn({ ...run, text: "hello" });
  expect(await openQuestion("busy")).toBe(callId);

  await answer("busy", callId, "Red");
  await expect
    .poll(async () => (await said(main)).slice(-2), { timeout: 15_000 })
    .toEqual(["user: Two tests fail.", "assistant: You said: Two tests fail."]);
});

const duringSleep = async <T>(session: string, seconds: number, during: () => Promise<T>) => {
  let other: Promise<T> | undefined;
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "main", session, text: `call sleep {"seconds":${seconds}}` })) {
    outputs.push(output);
    if (output.type === "tool.call") other = during();
  }
  return { end: events(outputs).at(-1), other: await (other as Promise<T>) };
};

test("a message with the idle policy ends no sleep", async () => {
  const main = { agent: "main", session: "sleeps" };

  const { end, other: later } = await duringSleep("sleeps", 3, () =>
    post(main, { id: "idle-sleeps", text: "later", turnPolicy: "idle" })
  );

  expect(end).toEqual({ type: "turn.end", text: 'Tool said: {"type":"json","value":{"waitedSeconds":3}}' });
  expect(await later.result()).toEqual({ type: "reply", text: "You said: later" });
});

test("a message with the idle policy waits behind a message with the queue policy, in a turn of its own", async () => {
  const main = { agent: "main", session: "order" };

  const { end, other } = await duringSleep("order", 300, async () => {
    const later = await post(main, { id: "idle-order", text: "later", turnPolicy: "idle" });
    const next = await post(main, { id: "queue-order", text: "next", turnPolicy: "queue" });
    return { later, next };
  });

  expect(end).toMatchObject({ type: "turn.end", text: expect.stringContaining("Stopped early") });
  expect(await other.next.result()).toEqual({ type: "reply", text: "You said: next" });
  expect(await other.later.result()).toEqual({ type: "reply", text: "You said: later" });
  expect((await said(main)).slice(-4)).toEqual([
    "user: next",
    "assistant: You said: next",
    "user: later",
    "assistant: You said: later",
  ]);
});

test("a session refuses a replyTo that names no session, or that names the session itself", async () => {
  const run = { agent: "worker", session: "run-refused" };
  await turn({ ...run, text: "hello" });
  const handle = client.workflow.getHandle(sessionWorkflowId(run));
  const send = (replyTo: unknown) => handle.executeUpdate(MESSAGE_UPDATE, { args: [{ id: crypto.randomUUID(), text: "hi", replyTo }] });

  await expect(send({ agent: "main" })).rejects.toMatchObject({
    cause: { message: "The `replyTo` of a message needs an `agent` and a `session`." },
  });
  await expect(send(run)).rejects.toMatchObject({
    cause: { message: "The `replyTo` of a message names another session, and this is the session that got the message." },
  });
  await expect(send({ agent: "main", session: "x", text: { reply: 5 } })).rejects.toMatchObject({
    cause: { message: "The `text` of a `replyTo` has a `reply` and an `error`, and each is a string." },
  });
});
