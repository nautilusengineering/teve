import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Context } from "@temporalio/activity";
import { Client, WithStartWorkflowOperation } from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { cancelTurn, clearSession, getMessages, type SessionOutput, sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn, submitMessage } from "../src/client.js";
import * as activityModule from "../src/activities.js";
import { STATE_COMMIT_UPDATE } from "../src/session-state.js";
import { temporalCliPath } from "../src/connect.js";
import type { ToolSession } from "../src/define.js";
import { DEFAULT_TASK_QUEUE, EVENTS_QUERY, MESSAGE_UPDATE, SESSION_WORKFLOW, type MessageInput, type TurnOutcome } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
const committedBeforeCancel = Promise.withResolvers<void>();
const parallelActivityAttempts: number[] = [];

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", "test-state-code-mode-signing-key-0123456789");
  root = copyFixture("session-context");
  const streaming = path.join(root, "agents/streaming");
  mkdirSync(path.join(streaming, "hooks"), { recursive: true });
  mkdirSync(path.join(streaming, "tools"), { recursive: true });
  writeFileSync(path.join(streaming, "agent.ts"), 'export default { model: "mock" };');
  writeFileSync(path.join(streaming, "instructions.md"), "Help the user.");
  writeFileSync(path.join(streaming, "state.ts"), `
    import { defineState } from "@nautilusengineering/teve/context";
    export const deltas = defineState("test.deltas", () => 0);
  `);
  writeFileSync(path.join(streaming, "hooks/count.ts"), `
    import { defineHook } from "@nautilusengineering/teve/hooks";
    import { deltas } from "../state.js";
    export default defineHook({ events: { "content.delta"() { deltas.update((value) => value + 1); } } });
  `);
  writeFileSync(path.join(streaming, "tools/count.ts"), `
    import { deltas } from "../state.js";
    export default { description: "Read the count.", inputSchema: { type: "object" }, execute: () => deltas.get() };
  `);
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
  const createActivities = activityModule.createActivities;
  vi.spyOn(activityModule, "createActivities").mockImplementation((...args) => {
    const activities = createActivities(...args);
    return {
      ...activities,
      async runTool(input) {
        const context = Context.current();
        if (input.tool === "counter" && context.info.workflowExecution?.workflowId === "teve:state:parallel-state") {
          parallelActivityAttempts.push(context.info.attempt);
        }
        const result = await activities.runTool(input);
        if (input.tool !== "counter") return result;
        const operation = (input.input as { operation?: string }).operation;
        if (operation === "crash" && context.info.attempt === 1) {
          throw new Error("Worker lost the activity result after committing state.");
        }
        if (operation === "cancel-after") {
          committedBeforeCancel.resolve();
          if (!context.cancellationSignal.aborted) {
            await new Promise<void>((resolve) => context.cancellationSignal.addEventListener("abort", () => resolve(), { once: true }));
          }
        }
        return result;
      },
    };
  });
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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

test("the sandbox definition reads the sender whose call starts the sandbox, and the next sender after a delete", async () => {
  const shared = globalThis as { boxedSandboxSessions?: ToolSession[] };
  shared.boxedSandboxSessions = [];
  const opened = shared.boxedSandboxSessions;

  await send("boxed", "opened", { text: 'call bash {"command":"true"}', auth: alice });
  await send("boxed", "opened", { text: 'call bash {"command":"true"}', auth: bob });
  expect(opened).toMatchObject([
    { id: expect.stringMatching(/^teve:boxed:opened:/), turn: { sequence: 0 }, auth: { current: alice, initiator: alice } },
  ]);

  await send("boxed", "opened", { text: "call drop_sandbox {}", auth: bob });
  await send("boxed", "opened", { text: 'call bash {"command":"true"}', auth: bob });
  expect(opened.slice(1)).toMatchObject([
    { id: expect.stringMatching(/^teve:boxed:opened:/), turn: { sequence: 3 }, auth: { current: bob, initiator: alice } },
  ]);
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

const countsIn = (outputs: SessionOutput[]) =>
  outputs.flatMap((output) => output.type === "tool.result" && output.tool === "counter" ? [output.output] : []);

test("authored state survives Continue-As-New and clear, and a new session starts fresh", async () => {
  const ref = { agent: "state", session: "durable" };
  const sendCounter = (operation: string) => send(ref.agent, ref.session, { text: `call counter ${JSON.stringify({ operation })}` });
  expect(countsIn(await sendCounter("add"))).toEqual([1]);
  const firstRun = await runId(ref.agent, ref.session);
  for (let i = 0; i < 5 && await runId(ref.agent, ref.session) === firstRun; i++) {
    expect(countsIn(await sendCounter("read"))).toEqual([1]);
  }
  await expect.poll(() => runId(ref.agent, ref.session)).not.toBe(firstRun);
  await clearSession(client, ref);
  expect(countsIn(await sendCounter("read"))).toEqual([1]);
  expect(countsIn(await send(ref.agent, "fresh", { text: 'call counter {"operation":"read"}' }))).toEqual([0]);
});

test("parallel tools increment the same slot without failing after executing", async () => {
  const ref = { agent: "state", session: "parallel-state" };
  const operations = [ "add", "other", "add", "add", "add", "add" ];
  const outputs = await send(ref.agent, ref.session, {
    text: "parallel " + JSON.stringify(operations.map((operation) => ["counter", { operation }])),
  });
  expect(countsIn(outputs)).toHaveLength(operations.length);
  expect(parallelActivityAttempts).toEqual(operations.map(() => 1));
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([5]);
});

test("a terminal tool error preserves its state", async () => {
  const ref = { agent: "state", session: "failed-state" };
  const failed = await send(ref.agent, ref.session, { text: 'call counter {"operation":"fail"}' });
  expect(JSON.stringify(failed)).toContain("failed after writing");
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([1]);
});

test("channel delivery, opening hooks, dynamic callbacks, and settled hooks share session state", async () => {
  const ref = { agent: "state", session: "callback-state" };
  const observe = async () => {
    const workflowId = sessionWorkflowId(ref);
    const offset = await sessionStreamOffset(client, ref).catch(() => 0);
    const id = randomUUID();
    const update = await client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [{ id, text: "call state_view {}", channel: { name: "test" } }],
      updateId: id,
      waitForStage: "ACCEPTED",
      startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
        workflowId,
        taskQueue: DEFAULT_TASK_QUEUE,
        args: [{ agent: ref.agent }],
        workflowIdConflictPolicy: "USE_EXISTING",
      }),
    });
    const outputs: SessionOutput[] = [];
    for await (const output of streamTurn(client, ref, offset, id)) outputs.push(output);
    await update.result();
    return outputs.find((event) => event.type === "tool.result" && event.tool === "state_view");
  };
  expect(await observe()).toMatchObject({ output: { configured: 1, delivered: 1, opened: 1, prepared: 1, settled: 0 } });
  expect(await observe()).toMatchObject({ output: { configured: 2, delivered: 2, opened: 2, prepared: 3, settled: 1 } });
});

test("workflow tool continuations commit once and reject state access inside ctx.step", async () => {
  const ref = { agent: "state", session: "workflow-state" };
  const call = (step: boolean) => send(ref.agent, ref.session, { text: `call durable_counter {"step":${step}}` });
  const first = await call(false);
  expect(first.find((event) => event.type === "tool.result" && event.tool === "durable_counter")).toMatchObject({ output: 1 });
  expect(JSON.stringify(await call(true))).toContain("unavailable inside a ctx.step() function");
});

test("a retry commits its successful attempt once and cancelling a later call discards its private writes", async () => {
  const ref = { agent: "state", session: "retry-state" };
  const initial = await send(ref.agent, ref.session, { text: 'call counter {"operation":"retry"}' });
  expect(countsIn(initial)).toEqual([{ count: 1, attempt: 2 }]);
  const waiting = send(ref.agent, ref.session, { text: 'call counter {"operation":"wait"}' });
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) =>
    event.type === "call.progress" && event.output === "waiting after writing");
  await cancelTurn(client, ref);
  await waiting;
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([1]);
});

test("a delegated copy starts fresh and cannot change the parent's state", async () => {
  const ref = { agent: "state", session: "child-state" };
  const parent = (text: string) => send(ref.agent, ref.session, { text });
  expect(countsIn(await parent('call counter {"operation":"add"}'))).toEqual([1]);
  expect(countsIn(await parent('call counter {"operation":"add"}'))).toEqual([2]);
  const outputs = await parent("call agent " + JSON.stringify({ message: 'call counter {"operation":"add"}' }));
  const child = outputs.find((event) => event.type === "tool.result" && event.tool === "agent");
  expect(child?.type).toBe("tool.result");
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => {
    if (event.type !== "call.settled" || child?.type !== "tool.result" || event.callId !== child.callId) return false;
    expect(event).toMatchObject({ outcome: "completed", output: expect.stringContaining('"value":1') });
    return true;
  });
  await clearSession(client, ref);
  expect(countsIn(await parent('call counter {"operation":"read"}'))).toEqual([2]);
});

test("a fresh worker restores state and the original run with live state Updates replays", async () => {
  const ref = { agent: "state", session: "restart-state" };
  const workflowId = sessionWorkflowId(ref);
  const initial = await client.workflow.start(SESSION_WORKFLOW, {
    workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
  });
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"add"}' }))).toEqual([1]);
  const history = await client.workflow.getHandle(workflowId, initial.firstExecutionRunId).fetchHistory();
  expect(history.events?.some((event) =>
    event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.name === STATE_COMMIT_UPDATE,
  )).toBe(true);
  await Worker.runReplayHistory({ workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)) }, history, workflowId);
  worker.shutdown();
  await running;
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([1]);
});

test("a retry after committing preserves one update, even when the activity result was lost", async () => {
  const ref = { agent: "state", session: "lost-result" };
  const output = await send(ref.agent, ref.session, { text: 'call counter {"operation":"crash"}' });
  expect(countsIn(output)).toEqual([{ count: 1, attempt: 2 }]);
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([1]);
});

test("cancelling after commit retains the state even if the tool result is abandoned", async () => {
  const ref = { agent: "state", session: "cancel-after-commit" };
  const inFlight = send(ref.agent, ref.session, { text: 'call counter {"operation":"cancel-after"}' });
  await committedBeforeCancel.promise;
  await cancelTurn(client, ref);
  await inFlight;
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([1]);
});

test("a concurrent write to a read-only slot does not reject a write to another slot", async () => {
  const ref = { agent: "state", session: "independent-reads" };
  const outputs = await send(ref.agent, ref.session, {
    text: 'parallel [["counter",{"operation":"copy"}],["counter",{"operation":"add"}]]',
  });
  expect(countsIn(outputs)).toEqual(expect.arrayContaining([{ observed: 0 }, 1]));
});

test("parallel tools rebase a value near the serialized session state limit", async () => {
  const ref = { agent: "state", session: "large-parallel-state" };
  const outputs = await send(ref.agent, ref.session, {
    text: "parallel " + JSON.stringify(Array.from({ length: 4 }, () => ["counter", { operation: "large" }])),
  });
  expect(countsIn(outputs)).toHaveLength(4);
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"large-read"}' }))).toEqual([4]);
});

test("reading a new slot emits no session state Update", async () => {
  const ref = { agent: "caller", session: "read-only-state" };
  const workflowId = sessionWorkflowId(ref);
  const initial = await client.workflow.start(SESSION_WORKFLOW, {
    workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
  });
  const outputs = await send(ref.agent, ref.session, { text: "call read_state {}" });
  expect(outputs).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "read_state", output: "hello" }));
  const history = await client.workflow.getHandle(workflowId, initial.firstExecutionRunId).fetchHistory();
  expect(history.events?.some((event) => event.activityTaskScheduledEventAttributes?.activityType?.name === "runTool")).toBe(true);
  expect(history.events?.some((event) =>
    event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.name === STATE_COMMIT_UPDATE,
  )).toBe(false);
});

test("a hook that writes state on every delta batches its commits and loses none", async () => {
  const ref = { agent: "streaming", session: "delta-state" };
  const workflowId = sessionWorkflowId(ref);
  const initial = await client.workflow.start(SESSION_WORKFLOW, {
    workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
  });
  const streamed = await send(ref.agent, ref.session, { text: "say " + "word ".repeat(200) + "end" });
  const deltas = streamed.filter((output) => output.type === "text.delta").length;
  expect(deltas).toBeGreaterThan(200);
  const outputs = await send(ref.agent, ref.session, { text: "call count {}" });
  expect(outputs).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "count", output: deltas }));
  const history = await client.workflow.getHandle(workflowId, initial.firstExecutionRunId).fetchHistory();
  const commits = history.events?.filter((event) =>
    event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.name === STATE_COMMIT_UPDATE).length;
  expect(commits).toBeGreaterThan(0);
  expect(commits).toBeLessThan(10);
});

test("Code Mode nested calls can commit concurrent updates while the program waits", async () => {
  const ref = { agent: "state", session: "program-state" };
  const js = 'return await Promise.all([tools.counter({operation: "add"}), tools.counter({operation: "add"})]);';
  const outputs = await send(ref.agent, ref.session, { text: "call toolbox " + JSON.stringify({ js }), auth: alice, approvals: true });
  expect(outputs).toContainEqual(expect.objectContaining({
    type: "tool.result", tool: "toolbox", output: [expect.any(Number), expect.any(Number)],
  }));
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}', auth: alice }))).toEqual([2]);
});

test("a backgrounded program commits both parallel state updates", async () => {
  const ref = { agent: "state", session: "background-program-state" };
  const js = `
    await ctx.progress("ready to steer");
    await ctx.sleep(3);
    return await Promise.all([tools.counter({operation: "add"}), tools.counter({operation: "add"})]);
  `;
  const output: SessionOutput[] = [];
  for await (const event of sendMessage(client, { ...ref, text: "call toolbox " + JSON.stringify({ js }), auth: alice, approvals: true })) {
    output.push(event);
    if (event.type === "call.progress" && event.output === "ready to steer") {
      await submitMessage(client, { ...ref, text: "say steering received", auth: alice, approvals: true });
    }
  }
  const task = output.find((event) => event.type === "task.started");
  expect(task).toMatchObject({ name: "toolbox" });
  expect(output).toContainEqual(expect.objectContaining({
    type: "call.settled", taskId: task!.taskId, outcome: "completed", output: [expect.any(Number), expect.any(Number)],
  }));
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}', auth: alice }))).toEqual([2]);
});

test("a workflow reset preserves two committed writes and a lazy initialization", async () => {
  const ref = { agent: "state", session: "reset-state" };
  const workflowId = sessionWorkflowId(ref);
  const initial = await client.workflow.start(SESSION_WORKFLOW, {
    workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
  });
  const originalRunId = initial.firstExecutionRunId;
  const before = await send(ref.agent, ref.session, {
    text: 'parallel [["counter",{"operation":"add"}],["counter",{"operation":"add"}],["counter",{"operation":"read-run"}]]',
  });
  expect(countsIn(before)).toContain(originalRunId);
  const history = await client.workflow.getHandle(workflowId, originalRunId).fetchHistory();
  const resetPoint = history.events?.findLast((event) => event.workflowTaskCompletedEventAttributes);
  expect(resetPoint?.eventId).toBeDefined();
  const reset = await client.workflowService.resetWorkflowExecution({
    namespace: client.options.namespace,
    workflowExecution: { workflowId, runId: originalRunId },
    workflowTaskFinishEventId: resetPoint!.eventId!,
    reason: "preserve committed authored state",
    requestId: randomUUID(),
  });
  expect(reset.runId).not.toBe(originalRunId);
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read"}' }))).toEqual([2]);
  expect(countsIn(await send(ref.agent, ref.session, { text: 'call counter {"operation":"read-run"}' }))).toEqual([originalRunId]);
});

test("settled hooks commit state for all 140 calls in a turn", async () => {
  const ref = { agent: "state", session: "long-hook-turn" };
  const outputs = await send(ref.agent, ref.session, {
    text: "parallel " + JSON.stringify(Array.from({ length: 140 }, () => ["counter", { operation: "read" }])),
  });
  expect(countsIn(outputs)).toHaveLength(140);
  const after = await send(ref.agent, ref.session, { text: "call state_view {}" });
  expect(after).toContainEqual(expect.objectContaining({
    type: "tool.result", tool: "state_view", output: expect.objectContaining({ settled: 140 }),
  }));
});
