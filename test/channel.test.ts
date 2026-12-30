import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Client, WorkflowUpdateFailedError } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createActivities } from "../src/activities.js";
import { sessionOperations } from "../src/channels/session.js";
import { SessionNotActiveError } from "../src/channels/shims/channel.js";
import { DEFAULT_TASK_QUEUE, EVENTS_QUERY, type EventsPage, OPEN_QUESTION_QUERY } from "../src/types.js";
import { channelFileUrl, clearSession, getMessages, pendingInteractions, sendMessage, sessionWorkflowId, streamTurn } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, type ChannelHandler, createChannelHandler, createTeveWorker } from "../src/worker.js";
import type { Inbound, PlatformCall } from "./fixtures/project/lib/chat-adapter.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
const ordinaryStream = mock.model.doStream.bind(mock.model);
mock.model.doStream = async (options) => {
  const result = await ordinaryStream(options);
  if (!JSON.stringify(options.prompt.at(-1)).includes("seed budget usage")) return result;
  return {
    ...result,
    stream: result.stream.pipeThrough(new TransformStream({
      transform(part, output) {
        output.enqueue(part.type !== "finish" ? part : {
          ...part, usage: { ...part.usage, inputTokens: { ...part.usage.inputTokens, total: 40_000_000 } },
        });
      },
    })),
  };
};
let root: string;
let registry: AgentRegistry;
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
  const waiter = root + "/agents/waiter";
  writeFileSync(waiter + "/agent.ts", `
    import { defineAgent } from "@nautilusengineering/teve";
    export default defineAgent({ model: "mock", compaction: false });
  `);
  writeFileSync(waiter + "/channels/silent.ts", `
    import { defineChannel } from "@nautilusengineering/teve/channels";
    export default defineChannel({ routes: [] });
  `);
  writeFileSync(waiter + "/channels/intake.ts", `
    import { defineChannel, POST } from "@nautilusengineering/teve/channels";
    import chat from "./chat.js";
    export default defineChannel({
      routes: [POST("/intake", async (_request, ctx) => {
        const delivery = await ctx.to(chat, { threadId: "test:intake", adapterName: "test" }).send(
          'call forward {"mode":"identity"}', {
            auth: { authenticator: "intake", principalType: "service", principalId: "verified-event", attributes: {} },
            metadata: { source: "intake" },
            history: [{ role: "assistant", text: "Earlier investigation" }],
            context: ["Incoming incident"],
            idempotencyKey: "intake:event-1",
            turnPolicy: { mode: "queue" },
            title: "Investigate",
          },
        );
        const [started] = await Array.fromAsync(delivery.stream());
        return Response.json({ sessionId: delivery.sessionId, started });
      })],
    });
  `);
  writeFileSync(waiter + "/tools/forward.ts", `
    import { defineTool } from "@nautilusengineering/teve";
    import { defineChannel } from "@nautilusengineering/teve/channels";
    import chat from "../channels/chat.js";
    import silent from "../channels/silent.js";
    export default defineTool({
      description: "Forward a request to chat.",
      inputSchema: { type: "object" },
      endsTurn: (output) => output.id === "teve:waiter:chat:test:conditional",
      async execute({ mode }, ctx) {
        if (mode === "identity") return ctx.session.auth;
        if (mode === "messages") return { messages: await ctx.messages(), channel: ctx.channel };
        if (mode === "measure") {
          const [context, opening] = await ctx.messages();
          return { length: context.content.length, opening: opening.content };
        }
        const channel = mode === "foreign" ? defineChannel({ routes: [] }) : mode === "silent" ? silent : chat;
        const target = { threadId: "test:" + mode, adapterName: "test",
          ...(mode === "large-target" && { transient: "x".repeat(270000) }),
        };
        const auth = ctx.session.auth.current;
        if (mode === "spoof") auth.attributes.tenant = "other";
        const delivery = await ctx.to(channel, target).send('call forward {"mode":"identity"}', {
          auth, idempotencyKey: mode === "invalid" ? "" : ctx.session.id + ":" + ctx.callId,
          history: [{ role: "assistant", text: "Prior answer" }], context: ["Background"], turnPolicy: "queue",
        });
        return { id: delivery.sessionId, reply: (await delivery.result()).reply };
      },
    });
  `);
  writeFileSync(waiter + "/tools/fork.ts", `
    import { defineWorkflowTool } from "@nautilusengineering/teve";
    import chat from "../channels/chat.js";
    let attempts = 0;
    export default defineWorkflowTool({
      description: "Hand off from a durable step.",
      inputSchema: { type: "object" },
      retries: 1,
      async execute({ outside }, ctx) {
        const target = { threadId: "test:retry", adapterName: "test" };
        if (outside) ctx.to(chat, target);
        const id = await ctx.step("send", async () => {
          const delivery = await ctx.to(chat, target).send("Investigate", {
            auth: ctx.session.auth.current, idempotencyKey: ctx.session.id + ":" + ctx.callId,
          });
          if (++attempts === 1) throw new Error("Lost the delivery receipt");
          return delivery.sessionId;
        });
        await ctx.sleep("10 milliseconds");
        return { id, attempts };
      },
    });
  `);
  for (const [name, endsTurn, seconds] of [["read_step", false, 5], ["read_step_foreground", true, 300]] as const) {
    writeFileSync(waiter + "/tools/" + name + ".ts", `
      import { defineWorkflowTool } from "@nautilusengineering/teve";
      let attempts = 0;
      export default defineWorkflowTool({
        description: "Read the model step before and after sleeping.",
        inputSchema: { type: "object" },
        endsTurn: ${endsTurn},
        retries: 1,
        async execute(_input, ctx) {
          const before = await ctx.step("read", async () => {
            const messages = await ctx.messages();
            if (++attempts === 1) throw new Error("Lost the read result.");
            return messages;
          });
          const delay = await ctx.sleep("${seconds} seconds");
          return { before, after: await ctx.messages(), attempts, delay };
        },
      });
    `);
  }
  registry = new AgentRegistry(root);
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
  expect(handler.routes()).toEqual(["GET /eve/v1/test", "POST /eve/v1/test", "POST /intake"]);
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

test("Session.reply reports a session that is closing as inactive", async () => {
  const closing = new WorkflowUpdateFailedError("The update failed.",
    ApplicationFailure.nonRetryable("The session is closing.", "SessionNotActive"));
  const stub = { workflow: { getHandle: () => ({ executeUpdate: () => Promise.reject(closing) }) } } as unknown as Client;
  const session = sessionOperations({ client: stub, agent: "waiter", channel: "chat", taskQueue: DEFAULT_TASK_QUEUE })
    .attachSession("chat:test:closing");
  await expect(session.reply("hello")).rejects.toBeInstanceOf(SessionNotActiveError);
});

test("Session.emitData reaches a session addressed by its channel thread, and not another channel's", async () => {
  const thread = "test:emit-data";
  const ref = { agent: "waiter", session: `chat:${thread}` };
  await webhook({ kind: "message", thread, id: "emit-data", text: "hello" });
  await expect.poll(() => shown(thread), { timeout: 20_000 }).toEqual(["You said: hello"]);
  await chatSession(ref.session).emitData("job", { step: 1 }, { id: "job-1" });
  const page = await client.workflow.getHandle(sessionWorkflowId(ref)).query<EventsPage, [number]>(EVENTS_QUERY, 0);
  expect(page.events.map(([, event]) => event)).toContainEqual(
    expect.objectContaining({ type: "data.emitted", kind: "job", value: { step: 1 } }),
  );
  await expect(sessionOperations({ client, agent: "waiter", channel: "silent", taskQueue: DEFAULT_TASK_QUEUE })
    .attachSession(ref.session).emitData("job", { step: 2 })).rejects.toBeInstanceOf(SessionNotActiveError);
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

const caller = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "one" } };

async function handoff(session: string, text: string) {
  const events = [];
  for await (const event of sendMessage(client, { agent: "waiter", session, text, auth: caller })) events.push(event);
  return events;
}

test("ctx.to sends history, context and caller to the channel and returns its delivery", async () => {
  const events = await handoff("source", 'call forward {"mode":"destination"}');
  const result = events.find((event) => event.type === "tool.result");
  expect(result).toMatchObject({ output: { id: "teve:waiter:chat:test:destination", reply: expect.stringContaining("alice") } });
  const messages = await getMessages(client, { agent: "waiter", session: "chat:test:destination" });
  expect(messages.slice(0, 2)).toEqual([
    { role: "assistant", content: "Prior answer" }, { role: "user", content: "Background" },
  ]);
  expect(messages.find((message) => message.role === "tool")).toMatchObject({
    content: [{ output: { value: { current: caller, initiator: caller } } }],
  });
});

test("a successful channel handoff can end the source turn based on its raw result", async () => {
  const events = await handoff("conditional-source", 'call forward {"mode":"conditional"}');
  expect(events).toContainEqual(expect.objectContaining({
    type: "tool.result", tool: "forward",
    output: { id: "teve:waiter:chat:test:conditional", reply: expect.stringContaining("alice") },
  }));
  expect(events.at(-1)).toEqual({ type: "turn.end", text: "" });
  expect(events.some(({ type }) => type === "text.delta")).toBe(false);
  await expect.poll(() => shown("test:conditional"), { timeout: 20_000 }).toEqual([expect.stringContaining("alice")]);
});

test("a route handoff keeps the verified service auth and send options", async () => {
  const invoke = () => handler(new Request("http://localhost/intake", { method: "POST" }));
  const response = await invoke();
  expect(await response?.json()).toMatchObject({
    sessionId: "teve:waiter:chat:test:intake",
    started: { type: "turn.started", data: { metadata: { source: "intake" } } },
  });
  expect(await (await invoke())?.json()).toMatchObject({ sessionId: "teve:waiter:chat:test:intake" });
  const history = await getMessages(client, { agent: "waiter", session: "chat:test:intake" });
  expect(history.slice(0, 2)).toEqual([
    { role: "assistant", content: "Earlier investigation" },
    { role: "user", content: "Incoming incident" },
  ]);
  expect(history.filter((message) => message.role === "tool")).toEqual([
    expect.objectContaining({ content: [expect.objectContaining({
      output: { type: "json", value: {
        current: { authenticator: "intake", principalType: "service", principalId: "verified-event", attributes: {} },
        initiator: { authenticator: "intake", principalType: "service", principalId: "verified-event", attributes: {} },
      } },
    })] }),
  ]);
});

test("ctx.messages contains the invoking model step, including context and preceding tool results", async () => {
  await handoff("step-context", 'call forward {"mode":"identity"}');
  const events = [];
  for await (const event of sendMessage(client, {
    agent: "waiter", session: "step-context", auth: caller,
    text: 'call forward {"mode":"messages"}', context: ["Request context"],
  })) events.push(event);
  const result = events.find((event) => event.type === "tool.result");
  expect(result).toMatchObject({ output: {
    channel: { kind: "unknown", metadata: {} },
    messages: [
      { role: "user" }, { role: "assistant" }, { role: "tool" }, { role: "assistant" },
      { role: "user", content: "Request context" },
      { role: "user", content: 'call forward {"mode":"messages"}' },
    ],
  } });
});

test("tools that ignore a large model step have small recorded activity inputs", async () => {
  const ref = { agent: "waiter", session: "large-unused-step" };
  const events = [];
  for await (const event of sendMessage(client, {
    ...ref, auth: caller, context: ["x".repeat(320_000)],
    text: 'parallel [["forward",{"mode":"identity"}],["forward",{"mode":"identity"}]]',
  })) events.push(event);
  expect(events.filter((event) => event.type === "tool.result")).toHaveLength(2);
  const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  const toolInputs = (history.events ?? []).flatMap(({ activityTaskScheduledEventAttributes: activity }) => {
    if (activity?.activityType?.name !== "runTool") return [];
    return [(activity.input?.payloads ?? []).reduce((bytes, payload) => bytes + (payload.data?.byteLength ?? 0), 0)];
  });
  expect(toolInputs).toHaveLength(2);
  expect(Math.max(...toolInputs)).toBeLessThan(8 * 1024);
});

test("ctx.messages reads a model step larger than 1 MiB through pages", async () => {
  const text = 'call forward {"mode":"measure"}';
  const events = [];
  for await (const event of sendMessage(client, {
    agent: "waiter", session: "paged-tool-step", auth: caller, context: ["x".repeat(1_120_000)], text,
  })) events.push(event);
  expect(events.find((event) => event.type === "tool.result")).toMatchObject({
    output: { length: 1_120_000, opening: text },
  });
});

test.each([
  ["read_step", 5, true],
  ["read_step_foreground", 300, false],
] as const)("a retried %s reads the same step after sleep and steering", async (tool, seconds, detached) => {
  const session = "retained-tool-step-" + tool;
  const opening = "call " + tool + " {}";
  const turn = handoff(session, opening);
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session }));
  await expect.poll(async () => {
    try {
      return (await handle.fetchHistory()).events?.some((event) =>
        Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds) === seconds,
      );
    } catch (error) {
      if (error instanceof Error && error.name === "WorkflowNotFoundError") return false;
      throw error;
    }
  }, { timeout: 15_000 }).toBe(true);
  const later = handoff(session, "Steer the turn after the model step.");
  const events = await turn;
  await later;
  const messages = [{ role: "user", content: opening }];
  const call = events.find((event) => event.type === "tool.call");
  const task = events.find((event) => event.type === "task.started");
  if (detached) {
    expect(task).toMatchObject({ kind: "tool", name: tool, startedBy: { callId: call!.callId } });
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool.result", callId: call!.callId, output: expect.stringContaining("Started task " + task!.taskId),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "call.settled", callId: call!.callId, taskId: task!.taskId, outcome: "completed",
      output: { before: messages, after: messages, attempts: 2, delay: { waitedSeconds: seconds } },
    }));
  } else {
    expect(task).toBeUndefined();
    expect(events.find((event) => event.type === "tool.result")).toMatchObject({
      output: { before: messages, after: messages, attempts: 2, delay: { interrupted: true } },
    });
  }
});

test("only the Temporal message payload counts against the handoff budget", async () => {
  const events = await handoff("large-target", 'call forward {"mode":"large-target"}');
  expect(events.find((event) => event.type === "tool.result")).toMatchObject({
    output: { id: "teve:waiter:chat:test:large-target" },
  });
});

test("a retried send reaches one turn and replay skips the recorded workflow step", async () => {
  const events = await handoff("retry-source", "call fork {}");
  expect(events.find((event) => event.type === "tool.result")).toMatchObject({
    output: { id: "teve:waiter:chat:test:retry", attempts: 2 },
  });
  await expect.poll(() => shown("test:retry"), { timeout: 20_000 }).toEqual(["You said: Investigate"]);
  expect(await getMessages(client, { agent: "waiter", session: "chat:test:retry" })).toHaveLength(2);
});

test.each([
  ["foreign", "not registered in this agent's channels"],
  ["silent", "does not implement receive"],
  ["spoof", "current caller"],
  ["invalid", "idempotencyKey"],
  ["outside", "inside ctx.step()"],
])("refuses a %s handoff", async (mode, reason) => {
  const text = mode === "outside" ? 'call fork {"outside":true}' : "call forward " + JSON.stringify({ mode });
  const events = await handoff("reject-" + mode, text);
  expect(events.find((event) => event.type === "tool.error")).toMatchObject({ message: expect.stringContaining(reason) });
});

test("a delegated tool cannot start a channel session", async () => {
  const activity = new MockActivityEnvironment({}, { client });
  await expect(activity.run(createActivities(registry).runTool, {
    agent: "waiter", tool: "forward", input: { mode: "delegated" }, callId: "fork",
    session: { parent: { sessionId: "root", callId: "delegate" }, auth: caller, initiator: caller, turnId: "t", turnSequence: 0 },
  })).rejects.toThrow("delegated session");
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



test.each(["approve", "deny"] as const)("a channel requester can %s a session budget prompt", async (optionId) => {
  const thread = `test:budget-${optionId}`;
  const ref = { agent: "waiter", session: `chat:${thread}` };
  await webhook({ kind: "message", thread, id: `budget-seed-${optionId}`, text: "seed budget usage" });
  await expect.poll(() => shown(thread).at(-1)).toBe("You said: seed budget usage");
  await webhook({ kind: "message", thread, id: `budget-next-${optionId}`, text: "resume this turn" });

  const cardOf = () => callsIn(thread).find((call) => JSON.stringify(call.body)?.includes("eve_input:"));
  await expect.poll(cardOf, { timeout: 3_000 }).toBeDefined();
  const card = cardOf()!;
  const button = (option: string) => JSON.stringify(card.body).match(/eve_input:[^"]+/g)?.find((id) => id.endsWith(`:${option}`));
  expect(button("approve")).toBeDefined();
  expect(button("deny")).toBeDefined();

  await webhook({ kind: "action", thread, user: "bob", messageId: card.messageId!, actionId: button("approve")!, value: "approve" });
  expect(shown(thread)).not.toContain("You said: resume this turn");
  expect(await pendingInteractions(client, ref)).toMatchObject([{ request: { kind: "budget" } }]);

  await webhook({ kind: "action", thread, messageId: card.messageId!, actionId: button(optionId)!, value: optionId });
  if (optionId === "approve") {
    await expect.poll(() => shown(thread).at(-1)).toBe("You said: resume this turn");
  } else {
    await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "turn.cancelled");
    await clearSession(client, { ...ref, auth: { authenticator: "chat-test", principalType: "user", principalId: "alice", attributes: {} } });
    await webhook({ kind: "message", thread, id: "budget-retry", text: "try again" });
    await expect.poll(() => callsIn(thread).filter((call) => call.method === "postMessage" &&
      JSON.stringify(call.body)?.includes("eve_input:")).length).toBe(2);
  }
});


test("a channel without a verified requester receives a terminal usage notice", async () => {
  const thread = "test:anonymous-meter";
  await webhook({ kind: "message", thread, id: "anon-seed", text: "seed budget usage" });
  await expect.poll(() => shown(thread).at(-1)).toBe("You said: seed budget usage");
  await webhook({ kind: "message", thread, id: "anon-next", text: "no verified requester" });
  await expect.poll(() => JSON.stringify(shown(thread))).toContain("The session reached its usage limit.");
  expect(JSON.stringify(shown(thread))).not.toContain("eve_input:");
  const id = sessionWorkflowId({ agent: "waiter", session: `chat:${thread}` });
  await expect(client.workflow.getHandle(id).result()).rejects.toMatchObject({ cause: { type: "SESSION_USAGE_LIMIT_REACHED" } });
});
