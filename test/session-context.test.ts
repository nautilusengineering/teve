import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import type { ToolSession } from "../src/define.js";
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

const send = async (agent: string, session: string, message: Sent) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, ...message })) outputs.push(output);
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
