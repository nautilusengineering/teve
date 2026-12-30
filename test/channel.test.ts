import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { sessionOperations } from "../src/channels/session.js";
import { SessionNotActiveError } from "../src/channels/shims/channel.js";
import { DEFAULT_TASK_QUEUE, OPEN_QUESTION_QUERY } from "../src/types.js";
import { channelFileUrl, getMessages, sendMessage, sessionWorkflowId, streamTurn } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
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
  handler = createChannelHandler({ registry, client });
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const webhook = async (body: Inbound) => {
  const response = await handler(
    new Request("http://localhost/eve/v1/test", { method: "POST", body: JSON.stringify(body) })
  );
  expect(response?.status).toBe(200);
  await handler.settled();
};

test("the channel's routes are the adapter's webhook", async () => {
  expect(handler.routes()).toEqual(["GET /eve/v1/test", "POST /eve/v1/test"]);
  expect(await handler(new Request("http://localhost/other", { method: "POST" }))).toBeUndefined();
});

test("a message in a thread starts a session, and the channel posts the reply to the thread", async () => {
  await webhook({ kind: "message", thread: "test:t-1", id: "m-1", text: "hello" });

  await expect.poll(() => shown("test:t-1"), { timeout: 20_000 }).toEqual(["You said: hello"]);
  expect(callsIn("test:t-1")[0]).toEqual({ method: "startTyping", threadId: "test:t-1", body: "Working..." });
  expect(JSON.stringify(await getMessages(client, { agent: "waiter", session: "chat:test:t-1" }))).toContain("hello");
});

test("the next message in the thread continues the session, and a message that arrives twice runs once", async () => {
  const modelCalls = mock.model.doStreamCalls.length;
  await webhook({ kind: "message", thread: "test:t-1", id: "m-2", text: "again" });
  await webhook({ kind: "message", thread: "test:t-1", id: "m-2", text: "again" });

  await expect.poll(() => shown("test:t-1"), { timeout: 20_000 }).toEqual(["You said: hello", "You said: again"]);
  expect(mock.model.doStreamCalls.length).toBe(modelCalls + 1);
  expect(await getMessages(client, { agent: "waiter", session: "chat:test:t-1" })).toHaveLength(4);
});

const chatSession = (session: string) =>
  sessionOperations({ client, agent: "waiter", channel: "chat", taskQueue: DEFAULT_TASK_QUEUE }).attachSession(session);

test("Session.reply posts once without typing or a model call and stays in assistant history", async () => {
  const thread = "test:literal";
  const ref = { agent: "waiter", session: `chat:${thread}` };
  await webhook({ kind: "message", thread, id: "before", text: "hello" });
  await expect.poll(() => shown(thread), { timeout: 20_000 }).toEqual(["You said: hello"]);
  const session = chatSession(ref.session);
  const text = "Support here. Your refund went out today.";
  const options = { auth: null, idempotencyKey: "refund" };
  const before = mock.model.doStreamCalls.length;
  const receipt = await session.reply(text, options);
  expect(receipt).toEqual({ sessionId: ref.session, deliveryId: "refund" });
  expect(await session.reply("duplicate", options)).toEqual(receipt);
  const events = [];
  for await (const event of streamTurn(client, ref, 0, receipt.deliveryId)) events.push(event);
  expect(events).toEqual([
    { type: "message.reply", id: "refund" },
    { type: "turn.end", text },
  ]);
  await expect.poll(() => shown(thread), { timeout: 20_000 }).toEqual(["You said: hello", text]);
  expect(callsIn(thread).filter((call) => call.method === "startTyping")).toHaveLength(1);
  expect(mock.model.doStreamCalls).toHaveLength(before);
  expect((await getMessages(client, ref)).slice(2)).toEqual([{ role: "assistant", content: text }]);
  await webhook({ kind: "message", thread, id: "after", text: "thanks" });
  await expect.poll(() => shown(thread).at(-1), { timeout: 20_000 }).toBe("You said: thanks");
  const prompt = mock.model.doStreamCalls.at(-1)!.prompt;
  expect(prompt.some((message) => message.role === "assistant" && JSON.stringify(message.content).includes(text))).toBe(true);
});

test("Session.reply queues separate turns without answering a pending question", async () => {
  const thread = "test:literal-question";
  const ref = { agent: "waiter", session: `chat:${thread}` };
  const question = { question: "Which color?", options: [
    { label: "Red", description: "A warm color." }, { label: "Blue", description: "A cool color." },
  ] };
  await webhook({ kind: "message", thread, id: "ask", text: `call ask_question ${JSON.stringify(question)}` });
  await expect.poll(() => JSON.stringify(shown(thread)), { timeout: 20_000 }).toContain("eve_input:");
  const session = chatSession(ref.session);
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  const open = () => handle.query<string | null>(OPEN_QUESTION_QUERY);
  const questionId = await open();
  expect(questionId).toBeTruthy();
  await session.reply("1");
  await session.reply("Another update");
  expect(await open()).toBe(questionId);
  await webhook({ kind: "message", thread, id: "answer", text: "2" });
  await expect.poll(() => shown(thread).slice(-2), { timeout: 20_000 }).toEqual(["1", "Another update"]);
  expect(JSON.stringify(shown(thread))).toContain("Answered: Blue");
  expect((await getMessages(client, ref)).slice(-2)).toEqual([
    { role: "assistant", content: "1" },
    { role: "assistant", content: "Another update" },
  ]);
});

test("Session.reply validates text and idempotency keys and never starts a missing session", async () => {
  const session = chatSession("chat:test:inactive");
  await expect(session.reply("   ")).rejects.toThrow("reply() requires nonempty text.");
  await expect(session.reply("hello", { idempotencyKey: "x".repeat(257) })).rejects.toThrow("idempotencyKey");
  await expect(session.reply("hello")).rejects.toBeInstanceOf(SessionNotActiveError);
  expect(await session.active()).toBe(false);
});

test("a question is a card with a button for each option, and a click answers it", async () => {
  const question = {
    question: "Which color?",
    options: [
      { label: "Red", description: "A warm color." },
      { label: "Blue", description: "A cool color." },
    ],
  };
  await webhook({ kind: "message", thread: "test:t-2", id: "q-1", text: `call ask_question ${JSON.stringify(question)}` });

  const cardOf = () => callsIn("test:t-2").find((call) => (call.body as { card?: unknown } | undefined)?.card !== undefined);
  await expect.poll(cardOf, { timeout: 20_000 }).toBeDefined();
  const card = cardOf() as PlatformCall;
  const buttons = JSON.stringify(card.body).match(/eve_input:[^"]+/g) ?? [];
  expect(buttons).toHaveLength(2);
  const blue = buttons.find((id) => id.endsWith(":Blue")) as string;

  await webhook({ kind: "action", thread: "test:t-2", messageId: card.messageId as string, actionId: blue, value: "Blue" });

  const answer = 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}';
  await expect.poll(() => shown("test:t-2").at(-1), { timeout: 20_000 }).toBe(answer);
  expect(JSON.stringify(shown("test:t-2")[0])).toContain("Answered: Blue");
  expect(JSON.stringify(shown("test:t-2")[0])).not.toContain("eve_input:");

  await webhook({ kind: "action", thread: "test:t-2", messageId: card.messageId as string, actionId: blue, value: "Blue" });
  expect(callsIn("test:t-2").at(-1)).toMatchObject({
    method: "postEphemeral",
    body: { markdown: "This request is no longer active. Send a new message to start again." },
  });
});

test("a typed reply in the thread answers the question, by number or in the person's own words", async () => {
  const question = { question: "Which color?", options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ] };
  await webhook({ kind: "message", thread: "test:t-3", id: "q-2", text: `call ask_question ${JSON.stringify(question)}` });
  await expect.poll(() => JSON.stringify(shown("test:t-3")), { timeout: 20_000 }).toContain("eve_input:");

  await webhook({ kind: "message", thread: "test:t-3", id: "a-2", text: "2" });

  const answer = 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}';
  await expect.poll(() => shown("test:t-3").at(-1), { timeout: 20_000 }).toBe(answer);
  expect(JSON.stringify(shown("test:t-3")[0])).toContain("Answered: Blue");
});

test("a message that arrives during a turn joins it, and the thread gets one reply", async () => {
  await webhook({ kind: "message", thread: "test:t-4", id: "s-1", text: 'call sleep {"seconds":300}' });
  // Wait for the sleep's timer. A message that arrives before the turn's first model call gets a turn of its own.
  const session = client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session: "chat:test:t-4" }));
  const sleeping = async () => ((await session.fetchHistory()).events ?? []).some((event) => event.timerStartedEventAttributes);
  await expect.poll(sleeping, { timeout: 20_000 }).toBe(true);
  await webhook({ kind: "message", thread: "test:t-4", id: "s-2", text: "hurry" });

  await expect.poll(() => shown("test:t-4"), { timeout: 20_000 }).toEqual(["You said: hurry"]);
  const conversation = await getMessages(client, { agent: "waiter", session: "chat:test:t-4" });
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
});

test("a model call that starts over, before or after its finish, posts its narration once", async () => {
  await webhook({ kind: "message", thread: "test:t-retry", id: "r-1", text: "check again" });
  await expect.poll(() => shown("test:t-retry").length, { timeout: 20_000 }).toBe(2);
  await webhook({ kind: "message", thread: "test:t-retry", id: "r-2", text: "check twice" });
  await expect.poll(() => shown("test:t-retry").length, { timeout: 20_000 }).toBe(4);

  const reply = expect.stringMatching(/^Tool said: /);
  expect(shown("test:t-retry")).toEqual(["Let me check.", reply, "Let me check.", reply]);
});

test("a model call that starts over with new part IDs posts its text once", async () => {
  await webhook({ kind: "message", thread: "test:t-retry-reply", id: "n-1", text: "start over anew" });
  await expect.poll(() => shown("test:t-retry-reply").at(-1), { timeout: 20_000 }).toBe("You said: start over anew");
  expect(shown("test:t-retry-reply")).toEqual(["You said: start over anew"]);

  await webhook({ kind: "message", thread: "test:t-retry-ids", id: "n-2", text: "check anew" });
  await expect.poll(() => shown("test:t-retry-ids").length, { timeout: 20_000 }).toBe(2);
  await webhook({ kind: "message", thread: "test:t-retry-ids", id: "n-3", text: "check anew twice" });
  await expect.poll(() => shown("test:t-retry-ids").length, { timeout: 20_000 }).toBe(4);

  const reply = expect.stringMatching(/^Tool said: /);
  expect(shown("test:t-retry-ids")).toEqual(["Let me check.", reply, "Let me check.", reply]);
});

test("channel.receive starts a conversation from your side, and its delivery has a result and a stream", async () => {
  const delivery = await handler.receive({
    agent: "waiter",
    channel: "chat",
    message: "ping",
    target: { threadId: "test:t-9", adapterName: "test" },
  });

  expect(delivery.sessionId).toBe("teve:waiter:chat:test:t-9");
  expect(await delivery.result()).toMatchObject({ status: "completed", reply: "You said: ping" });
  await expect.poll(() => shown("test:t-9"), { timeout: 20_000 }).toEqual(["You said: ping"]);

  const types: string[] = [];
  for await (const event of delivery.stream()) types.push((event as { type: string }).type);
  expect(types.at(0)).toBe("turn.started");
  expect(types).toContain("content.completed");
  expect(types.at(-1)).toBe("turn.settled");
});

const FILES = Symbol.for("teve.test.platform-files");
const platformFiles: Map<string, Uint8Array> = ((
  globalThis as typeof globalThis & { [FILES]?: Map<string, Uint8Array> }
)[FILES] ??= new Map());

const filesInLastPrompt = () =>
  (mock.model.doStreamCalls.at(-1)?.prompt ?? [])
    .filter((message) => message.role === "user")
    .flatMap((message) => message.content);

test("a file of a message reaches the model as bytes, and the session keeps a reference", async () => {
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6, 7, 8]);
  platformFiles.set("https://files.test/cat.png", png);
  const large = new Uint8Array(3 * 1024 * 1024 + 1);
  large.set(png);
  platformFiles.set("https://files.test/large.png", large);
  await webhook({
    kind: "message",
    thread: "test:t-5",
    id: "f-1",
    text: "look",
    files: [
      { name: "cat.png", mediaType: "image/png", url: "https://files.test/cat.png" },
      { name: "gone.png", mediaType: "image/png", url: "https://files.test/gone.png" },
      { name: "data.zip", mediaType: "application/zip", url: "https://files.test/data.zip" },
      { name: "large.png", mediaType: "image/png", url: "https://files.test/large.png" },
    ],
  });
  await expect.poll(() => shown("test:t-5").length, { timeout: 20_000 }).toBe(1);

  const parts = filesInLastPrompt();
  expect(parts[0]).toEqual({ type: "text", text: "look" });
  expect(parts[1]).toMatchObject({ type: "file", mediaType: "image/png", filename: "cat.png", data: { type: "data" } });
  expect(Array.from((parts[1] as { data: { data: Uint8Array } }).data.data)).toEqual(Array.from(png));
  expect(parts[2]).toEqual({
    type: "text",
    text: "The file gone.png (image/png) did not reach you: the test download failed.",
  });
  expect(parts[3]).toMatchObject({ type: "text", text: expect.stringContaining("data.zip (application/zip) did not reach you") });
  expect(parts[4]).toMatchObject({ type: "text", text: expect.stringContaining("large.png (image/png) did not reach you") });

  const conversation = JSON.stringify(await getMessages(client, { agent: "waiter", session: "chat:test:t-5" }));
  expect(conversation).toContain("teve-file:");
  expect(conversation).not.toContain(Buffer.from(png).toString("base64"));
});

test("sendMessage passes a file by its URL, and the provider reads it", async () => {
  for await (const _ of sendMessage(client, {
    agent: "echo",
    session: "url-file",
    text: "read this",
    files: [{ url: "https://example.com/report.pdf", mediaType: "application/pdf", filename: "report.pdf" }],
  })) {
  }

  const file = filesInLastPrompt()[1] as { data: { type: string; url: URL } };
  expect(file).toMatchObject({ type: "file", mediaType: "application/pdf", data: { type: "url" } });
  expect(file.data.url).toBeInstanceOf(URL);
  expect(file.data.url.href).toBe("https://example.com/report.pdf");
});

test("sendMessage passes a file that a channel reads, and the worker reads it with the channel", async () => {
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  platformFiles.set("router:dog.png", png);
  for await (const _ of sendMessage(client, {
    agent: "echo",
    session: "channel-file",
    text: "look",
    files: [
      { url: channelFileUrl({ agent: "echo", channel: "files", url: "router:dog.png" }), mediaType: "image/png", filename: "dog.png" },
      { url: channelFileUrl({ agent: "echo", channel: "files", url: "router:gone.png" }), mediaType: "image/png", filename: "gone.png" },
    ],
  })) {
  }

  const parts = filesInLastPrompt();
  expect(parts[1]).toMatchObject({ type: "file", mediaType: "image/png", filename: "dog.png", data: { type: "data" } });
  expect(Array.from((parts[1] as { data: { data: Uint8Array } }).data.data)).toEqual(Array.from(png));
  expect(parts[2]).toEqual({ type: "text", text: "The file gone.png (image/png) did not reach you: its channel could not find it." });
  const conversation = JSON.stringify(await getMessages(client, { agent: "echo", session: "channel-file" }));
  expect(conversation).toContain("teve-file:");
  expect(conversation).not.toContain(Buffer.from(png).toString("base64"));
});

test("the session refuses a file whose URL does not parse", async () => {
  const sent = (async () => {
    for await (const _ of sendMessage(client, {
      agent: "echo",
      session: "bad-file",
      text: "read this",
      files: [{ url: "not a url", mediaType: "image/png" }],
    })) {
    }
  })();
  await expect(sent).rejects.toThrow("A file of a message needs a `url` that parses and a `mediaType`.");
});

