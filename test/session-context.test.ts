import { rmSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, type SessionOutput, sendMessage, sessionWorkflowId, submitMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import type { ToolSession } from "../src/define.js";
import { EVENTS_QUERY } from "../src/types.js";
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
  root = copyFixture("session-context");
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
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

const user = (principalId: string) => ({ attributes: {}, authenticator: "test", principalId, principalType: "user" });
const alice = user("alice");
const bob = user("bob");

type Sent = Omit<Parameters<typeof sendMessage>[1], "agent" | "session">;

const send = async (agent: string, session: string, message: Sent, by = client) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(by, { agent, session, ...message })) outputs.push(output);
  return outputs;
};

const calledIn = (outputs: SessionOutput[]) => {
  const result = outputs.find((output) => output.type === "tool.result" && output.tool === "who_called");
  const message = outputs.find((output) => output.type === "message.user");
  if (result?.type !== "tool.result" || message?.type !== "message.user") {
    throw new Error(`The turn has no result of who_called: ${JSON.stringify(outputs)}`);
  }
  return { messageId: message.id, ...(result.output as { sessionId: string; session: ToolSession }) };
};

const whoCalled = async (agent: string, session: string, auth?: ReturnType<typeof user> | null) =>
  calledIn(await send(agent, session, { text: "call who_called {}", ...(auth != null && { auth }) }));

const runId = async (agent: string, session: string) =>
  (await client.workflow.getHandle(sessionWorkflowId({ agent, session })).describe()).runId;

test("a tool reads the session, the turn, and who sent the message of the turn", async () => {
  const { messageId, sessionId, session } = await whoCalled("caller", "named", alice);

  expect(sessionId).toBe("teve:caller:named");
  expect(session).toEqual({
    id: "teve:caller:named",
    turn: { id: messageId, sequence: 0 },
    auth: { current: alice, initiator: alice },
  });
});

test("a tool reads null for a message that names no sender", async () => {
  const { session } = await whoCalled("caller", "unnamed");

  expect(session.auth).toEqual({ current: null, initiator: null });
});

test("a tool of the next turn reads the sender of that turn's message", async () => {
  expect((await whoCalled("caller", "shared", alice)).session.auth).toEqual({ current: alice, initiator: alice });

  const second = await whoCalled("caller", "shared", bob);
  expect(second.session.turn).toEqual({ id: second.messageId, sequence: 1 });
  expect(second.session.auth).toEqual({ current: bob, initiator: alice });

  const third = await whoCalled("caller", "shared");
  expect(third.session.turn.sequence).toBe(2);
  expect(third.session.auth).toEqual({ current: null, initiator: alice });
});

test("a tool of an agent with a sandbox reads the sender too", async () => {
  expect(registry.get("boxed").manifest.sandbox).toBe(true);

  const first = await whoCalled("boxed", "box", alice);
  expect(first.session).toEqual({
    id: "teve:boxed:box",
    turn: { id: first.messageId, sequence: 0 },
    auth: { current: alice, initiator: alice },
  });
  expect((await whoCalled("boxed", "box", bob)).session.auth).toEqual({ current: bob, initiator: alice });
  expect((await whoCalled("boxed", "box")).session.auth).toEqual({ current: null, initiator: alice });
});

test("a message that joins a turn names the sender for the tool calls after it, as it does for a connection", async () => {
  const first: SessionOutput[] = [];
  let joined: Promise<SessionOutput[]> | undefined;
  const sleeping = { agent: "caller", session: "joined", text: 'call sleep {"seconds":300}', auth: alice };
  for await (const output of sendMessage(client, sleeping)) {
    first.push(output);
    if (output.type === "tool.call" && output.tool === "sleep") {
      joined = send("caller", "joined", { text: "call who_called {}", auth: bob });
    }
  }
  const started = first.find((output) => output.type === "message.user");
  const { session } = calledIn(await (joined as Promise<SessionOutput[]>));

  expect(session.turn).toEqual({ id: started?.type === "message.user" ? started.id : undefined, sequence: 0 });
  expect(session.auth).toEqual({ current: bob, initiator: alice });
});

test("the initiator and the number of a turn cross to the next workflow run", async () => {
  expect((await whoCalled("caller", "long", alice)).session.auth.initiator).toEqual(alice);

  const before = await runId("caller", "long");
  let turns = 1;
  for (; (await runId("caller", "long")) === before; turns++) {
    if (turns > 12) throw new Error("The session did not continue as a new run.");
    await send("caller", "long", { text: `filler ${turns}`, auth: bob });
  }

  const { session } = await whoCalled("caller", "long", bob);
  expect(session.turn.sequence).toBe(turns);
  expect(session.auth).toEqual({ current: bob, initiator: alice });
});

test("a message brings earlier conversation that the session does not have", async () => {
  const ref = { agent: "caller", session: "history-1" };
  await send(ref.agent, ref.session, {
    text: "hello again",
    history: [
      { role: "user", text: "Make the headline bigger." },
      { role: "assistant", text: "Done. It is 20% bigger." },
    ],
  });

  const messages = await getMessages(client, ref);
  expect(messages.slice(0, 2)).toEqual([
    { role: "user", content: "Make the headline bigger." },
    { role: "assistant", content: "Done. It is 20% bigger." },
  ]);
  expect(messages[2]).toMatchObject({ role: "user" });
  expect(JSON.stringify(messages[2])).toContain("hello again");
});

test("a message's deliveryId is its ID, and a repeat yields the first turn's outcome without a second turn", async () => {
  const ref = { agent: "caller", session: "delivery-1" };
  const first = await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-1" });
  expect(first.find((output) => output.type === "message.user")).toMatchObject({ id: "delivery-1" });
  const messages = await getMessages(client, ref);

  expect(await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-1" })).toEqual([first.at(-1)]);
  expect(await getMessages(client, ref)).toEqual(messages);
});

test("repeats of a message leave no reader behind, and the session still takes the next message", async () => {
  const ref = { agent: "caller", session: "delivery-repeats" };
  const workflowId = sessionWorkflowId(ref);
  const first = await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-repeats" });
  const describes: string[] = [];
  const recording = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      describe(input, next) {
        describes.push(input.workflowExecution.workflowId);
        return next(input);
      },
    }] },
  });
  const described = () => describes.filter((id) => id === workflowId).length;

  // Temporal runs ten Updates of one workflow at a time, so a reader that held one per repeat blocked the next message.
  for (let repeat = 1; repeat <= 12; repeat++) {
    expect(await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-repeats" }, recording)).toEqual([first.at(-1)]);
  }
  await setTimeout(500);
  const afterRepeats = described();
  await setTimeout(2_000);

  expect(described()).toBe(afterRepeats);
  expect((await send(ref.agent, ref.session, { text: "and then" })).at(-1)).toMatchObject({ type: "turn.end", text: "You said: and then" });
});

test("a repeat whose events Query fails still ends with the first send's outcome", async () => {
  const ref = { agent: "caller", session: "delivery-query-fails" };
  const message = { text: "hello", deliveryId: "delivery-query-fails" };
  const first = await send(ref.agent, ref.session, message);
  const failing = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      async query(input, next) {
        if (input.queryType === EVENTS_QUERY) throw new Error("The worker did not answer the events Query.");
        return await next(input);
      },
    }] },
  });

  expect(await send(ref.agent, ref.session, message, failing)).toEqual([first.at(-1)]);
});

test("a repeat of a message that submitMessage admitted yields that message's turn, while it waits and after it ends", async () => {
  const ref = { agent: "caller", session: "delivery-admitted" };
  const message = { text: "hello", deliveryId: "delivery-admitted" };
  await submitMessage(client, { ...ref, text: 'call sleep {"seconds":2}' });
  await submitMessage(client, { ...ref, ...message, turnPolicy: "queue" });

  const turn = await send(ref.agent, ref.session, message);
  expect(turn[0]).toMatchObject({ type: "message.user", id: "delivery-admitted" });
  expect(turn.at(-1)).toMatchObject({ type: "turn.end", text: "You said: hello" });
  expect(await send(ref.agent, ref.session, message)).toEqual(turn);
  expect((await getMessages(client, ref)).filter((entry) => entry.role === "user")).toHaveLength(2);
});

test("a repeat that arrives while the first send's turn still runs ends with that turn's outcome", async () => {
  const ref = { agent: "caller", session: "delivery-running" };
  const message = { text: 'call sleep {"seconds":2}', deliveryId: "delivery-running" };
  const first: SessionOutput[] = [];
  let repeat: Promise<SessionOutput[]> | undefined;
  for await (const output of sendMessage(client, { ...ref, ...message })) {
    first.push(output);
    if (output.type === "tool.call") repeat = send(ref.agent, ref.session, message);
  }

  expect(first.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Tool said") });
  expect(await repeat).toEqual([first.at(-1)]);
  expect((await getMessages(client, ref)).filter((entry) => entry.role === "user")).toHaveLength(1);
});

test("a repeat after continue-as-new ends with the first send's outcome", async () => {
  const ref = { agent: "caller", session: "delivery-later" };
  const first = await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-later" });
  const before = await runId(ref.agent, ref.session);
  for (let turns = 1; (await runId(ref.agent, ref.session)) === before; turns++) {
    if (turns > 12) throw new Error("The session did not continue as a new run.");
    await send(ref.agent, ref.session, { text: `filler ${turns}` });
  }
  const messages = await getMessages(client, ref);

  expect(await send(ref.agent, ref.session, { text: "hello", deliveryId: "delivery-later" })).toEqual([first.at(-1)]);
  expect(await getMessages(client, ref)).toEqual(messages);
});
