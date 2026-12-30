import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { channelFrom } from "../src/channels/host.js";
import { sessionOperations, withSessionHost } from "../src/channels/session.js";
import { readOwnedInvocationRun } from "../src/channels/shims/session.js";
import { getMessages, type SessionOutput, sendMessage, sessionWorkflowId, streamTurn, submitMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { readSessionStream } from "../src/session-stream.js";
import {
  DEFAULT_TASK_QUEUE,
  EVENTS_QUERY,
  EVENTS_TOPIC,
  type EventsPage,
  MESSAGE_UPDATE,
  type PublishedEvent,
  READ_FROM_QUERY,
  type ReadFrom,
  type SessionInput,
} from "../src/types.js";
import { invocationOwnerKey } from "../src/vendor/eve/execution/invocation/metadata.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
const gate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
Object.assign(globalThis, { [Symbol.for("teve.test.gated-delivery")]: gate });
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  for (const [name, bytes] of [
    ["keeper", 1_000_000],
    ["capped", 400],
  ] as const) {
    cpSync(path.join(root, "agents", "echo"), path.join(root, "agents", name), { recursive: true });
    writeFileSync(
      path.join(root, "agents", name, "agent.ts"),
      `import { defineAgent } from "@nautilusengineering/teve";\n\nexport default defineAgent({ model: "mock", maxSteps: 3, eventHistoryBytes: ${bytes} });\n`
    );
  }
  const compactor = path.join(root, "agents", "compactor");
  cpSync(new URL("./fixtures/compaction/agents/compactor", import.meta.url), compactor, { recursive: true });
  writeFileSync(path.join(compactor, "agent.ts"), `
    export default { model: "mock", eventHistoryBytes: 200_000, compaction: { contextWindow: 4_000, threshold: 0.5 } };
  `);
  mkdirSync(path.join(root, "agents/waiter/channels"), { recursive: true });
  writeFileSync(path.join(root, "agents/waiter/channels/gated.ts"), `
    import { defineChannel } from "@nautilusengineering/teve/channels";
    const { entered, release } = globalThis[Symbol.for("teve.test.gated-delivery")];
    export default defineChannel({
      routes: [],
      async deliver({ message }) {
        if (message !== "say from bob") return;
        entered.resolve();
        await release.promise;
      },
    });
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
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const turn = async (agent: string, session: string, text: string, turnPolicy?: "queue") => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text, turnPolicy })) {
    if (output.type !== "text.delta") outputs.push(output);
  }
  return outputs;
};

const runId = async (agent: string, session: string) =>
  (await client.workflow.getHandle(sessionWorkflowId({ agent, session })).describe()).runId;

test("a long session continues as a new run, and every message still gets its answer", async () => {
  const runs = new Set<string>();
  const readFrom = (offset: number) =>
    client.workflow.getHandle(sessionWorkflowId({ agent: "echo", session: "long" })).query<ReadFrom, [number]>(READ_FROM_QUERY, offset);
  let firstTurnEnd = 0;
  for (let index = 0; index < 12; index++) {
    expect((await turn("echo", "long", `message ${index}`)).at(-1)).toEqual({
      type: "turn.end",
      text: `You said: message ${index}`,
    });
    runs.add(await runId("echo", "long"));
    if (index === 0) firstTurnEnd = (await readFrom(0)).end;
  }

  expect(runs.size).toBeGreaterThan(1);
  expect(JSON.stringify(await getMessages(client, { agent: "echo", session: "long" }))).toContain("message 0");
  expect(firstTurnEnd).toBeGreaterThan(0);
  expect((await readFrom(firstTurnEnd)).start).toBe(firstTurnEnd);
  expect((await readFrom(firstTurnEnd - 1)).start).toBe(0);
  const page = await client.workflow
    .getHandle(sessionWorkflowId({ agent: "echo", session: "long" }))
    .query<EventsPage, [number]>(EVENTS_QUERY, 0);
  expect(page.events[0]?.[0]).toBeGreaterThanOrEqual(firstTurnEnd);
});

const eventsFromStart = async (agent: string, session: string) => {
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent, session }));
  const events: EventsPage["events"] = [];
  let pages = 0;
  for (let from = 0; ; ) {
    const page = await handle.query<EventsPage, [number]>(EVENTS_QUERY, from);
    events.push(...page.events);
    pages += 1;
    if (page.next >= page.end) break;
    from = page.next;
  }
  return { events, pages };
};

const carried = async (agent: string, session: string) => {
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent, session }));
  const started = (await handle.fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
  const [input] = (started?.input?.payloads ?? []).map((payload) =>
    defaultPayloadConverter.fromPayload<SessionInput>(payload)
  );
  return input?.carried;
};

const replies = (events: EventsPage["events"]) =>
  events.flatMap(([, event]) => (event.type === "turn.end" ? [event.text] : []));

test("an agent with eventHistoryBytes keeps the events of earlier turns across runs", async () => {
  const runs = new Set<string>();
  let firstTurnEnd = 0;
  for (let index = 0; index < 12; index++) {
    await turn("keeper", "long", `message ${index}`);
    runs.add(await runId("keeper", "long"));
    if (index === 0) {
      firstTurnEnd = (
        await client.workflow
          .getHandle(sessionWorkflowId({ agent: "keeper", session: "long" }))
          .query<ReadFrom, [number]>(READ_FROM_QUERY, 0)
      ).end;
    }
  }
  expect(runs.size).toBeGreaterThan(1);
  const state = await carried("keeper", "long");
  expect(state?.stream.base_offset).toBeGreaterThanOrEqual(firstTurnEnd);
  expect(state?.history?.length).toBeGreaterThan(0);

  const { events } = await eventsFromStart("keeper", "long");
  const offsets = events.map(([offset]) => offset);
  expect(offsets[0]).toBe(0);
  expect(offsets).toEqual([...new Set(offsets)].sort((a, b) => a - b));
  expect(replies(events)).toEqual(Array.from({ length: 12 }, (_, index) => `You said: message ${index}`));
});

test("a session keeps the newest events up to eventHistoryBytes, and the oldest go", async () => {
  const runs = new Set<string>();
  for (let index = 0; index < 12; index++) {
    await turn("capped", "long", `message ${index}`);
    runs.add(await runId("capped", "long"));
  }
  expect(runs.size).toBeGreaterThan(1);
  const state = await carried("capped", "long");
  const bytes = (state?.history ?? []).reduce((sum, [, event]) => sum + JSON.stringify(event).length, 0);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(400);

  const said = replies((await eventsFromStart("capped", "long")).events);
  expect(said.length).toBeLessThan(12);
  expect(said.length).toBeGreaterThan(1);
  expect(said).toEqual(
    Array.from({ length: said.length }, (_, index) => `You said: message ${12 - said.length + index}`)
  );
});

test("a reader pages through the events of a long session from its start, and back from its end", async () => {
  const runs = new Set<string>();
  for (let index = 0; index < 8; index++) {
    await turn("keeper", "pages", `${index}:${"x".repeat(40_000)}`);
    runs.add(await runId("keeper", "pages"));
  }
  expect(runs.size).toBeGreaterThan(1);

  const { events: forward, pages } = await eventsFromStart("keeper", "pages");
  expect(pages).toBeGreaterThan(2);
  const texts = forward.flatMap(([, event]) => (event.type === "message.user" ? [event.text.slice(0, 2)] : []));
  expect(texts).toEqual(["0:", "1:", "2:", "3:", "4:", "5:", "6:", "7:"]);

  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "keeper", session: "pages" }));
  const backward: EventsPage["events"] = [];
  let backPages = 0;
  for (let before = Number.MAX_SAFE_INTEGER; ; ) {
    const page = await handle.query<EventsPage, [number, number]>(EVENTS_QUERY, 0, before);
    backward.unshift(...page.events);
    backPages += 1;
    if (page.next <= 0) break;
    before = page.next;
  }
  expect(backPages).toBeGreaterThan(2);
  expect(backward).toEqual(forward);

  const [low, high] = [forward[2]?.[0] as number, forward[6]?.[0] as number];
  const between = await handle.query<EventsPage, [number, number]>(EVENTS_QUERY, low, high);
  expect(between.events.map(([offset]) => offset)).toEqual(forward.slice(2, 6).map(([offset]) => offset));
  expect(between.next).toBe(low);
});

test("a stream reader follows the session into its next runs, and a read from before a run's log starts at it", async () => {
  const workflowId = sessionWorkflowId({ agent: "echo", session: "followed" });
  await turn("echo", "followed", "message 0");
  const replies: string[] = [];
  const reading = (async () => {
    for await (const { data } of readSessionStream(client, workflowId, [EVENTS_TOPIC], 0)) {
      const event = data as PublishedEvent;
      if (event.type === "turn.end") replies.push(event.text);
      if (replies.length === 12) return;
    }
  })();
  const runs = new Set([await runId("echo", "followed")]);
  for (let index = 1; index < 12; index++) {
    await expect.poll(() => replies.length, { timeout: 10_000 }).toBe(index);
    await turn("echo", "followed", `message ${index}`);
    runs.add(await runId("echo", "followed"));
  }
  await reading;

  expect(runs.size).toBeGreaterThan(1);
  expect(replies).toEqual(Array.from({ length: 12 }, (_, index) => `You said: message ${index}`));
  const first = await readSessionStream(client, workflowId, [], 0).next();
  expect(first.value?.offset).toBe((await carried("echo", "followed"))?.stream.base_offset);
  expect(first.value?.offset).toBeGreaterThan(0);
});

test("a message that waits for its turn keeps the session in its run until the message has its answer", async () => {
  const runs = new Set<string>();
  for (let index = 0; index < 8; index++) {
    let second: Promise<SessionOutput[]> | undefined;
    const first: SessionOutput[] = [];
    for await (const output of sendMessage(client, { agent: "waiter", session: "busy", text: 'call sleep {"seconds":60}' })) {
      first.push(output);
      if (output.type === "tool.call") second = turn("waiter", "busy", `waiting ${index}`, "queue");
    }
    expect((await (second as Promise<SessionOutput[]>)).at(-1)).toEqual({
      type: "turn.end",
      text: `You said: waiting ${index}`,
    });
    runs.add(await runId("waiter", "busy"));
  }
  expect(runs.size).toBeGreaterThan(1);
});

test("a message that Temporal delivers again to the next run gets the answer it already has", async () => {
  await turn("echo", "again", "hello");
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "echo", session: "again" }));
  const first = await handle.executeUpdate(MESSAGE_UPDATE, { args: [{ id: "once", text: "only once" }] });
  expect(first).toEqual({ type: "reply", text: "You said: only once" });

  const before = await runId("echo", "again");
  for (let index = 0; (await runId("echo", "again")) === before; index++) {
    if (index > 12) throw new Error("The session did not continue as a new run.");
    await turn("echo", "again", `filler ${index}`);
  }

  const modelCalls = mock.model.doStreamCalls.length;
  expect(await handle.executeUpdate(MESSAGE_UPDATE, { args: [{ id: "once", text: "only once" }] })).toEqual(first);
  expect(mock.model.doStreamCalls.length).toBe(modelCalls);
});

test("a session that a route created for a caller keeps its owner in the next run", async () => {
  const host = { client, agent: "echo", channel: "a2a", taskQueue: DEFAULT_TASK_QUEUE };
  const alice = { attributes: {}, authenticator: "test", principalId: "alice", principalType: "user" };
  const bob = { ...alice, principalId: "bob" };
  const { sessionId } = await sessionOperations(host).createSession({
    continuationToken: "a2a:first-message",
    externalInvocation: { continuationToken: "a2a:first-message", ownerKey: invocationOwnerKey(alice) },
    input: { message: "hello" },
  });
  const ownedBy = (caller: typeof alice) => withSessionHost(host, () => readOwnedInvocationRun(sessionId, caller));
  expect(await ownedBy(alice)).toMatchObject({ status: "running" });

  const before = await runId("echo", sessionId);
  for (let index = 0; (await runId("echo", sessionId)) === before; index++) {
    if (index > 12) throw new Error("The session did not continue as a new run.");
    await turn("echo", sessionId, `filler ${index}`);
  }

  expect(await ownedBy(alice)).toMatchObject({ status: "running" });
  expect(await ownedBy(bob)).toBeUndefined();
});

test("a delayed turn reader cannot consume a later caller's reply across run rotation", async () => {
  const agent = "waiter";
  const session = "delayed-reader";
  const auth = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "one" } };
  const reader = sendMessage(client, {
    agent, session, auth, text: 'call sleep {"seconds":60}', signal: AbortSignal.timeout(20_000),
  });
  const received: SessionOutput[] = [];
  for await (const event of reader) {
    received.push(event);
    if (event.type !== "tool.call") continue;
    const first = await runId(agent, session);
    const other = { ...auth, principalId: "bob", attributes: { tenant: "two" } };
    for (let i = 0; i < 6; i++) {
      const next = sendMessage(client, { agent, session, auth: other, turnPolicy: "queue", text: "say other caller" });
      const events: SessionOutput[] = [];
      for await (const output of next) events.push(output);
      expect(events.at(-1)).toMatchObject({ type: "turn.end", text: "other caller" });
    }
    expect(await runId(agent, session)).not.toBe(first);
  }
  expect(JSON.stringify(received)).not.toContain("other caller");
  expect(received.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Stopped early") });
});

test("literal replies and custom data survive active compaction and Continue-As-New", async () => {
  const agent = "compactor";
  const sessions = sessionOperations({ client, agent, channel: "eve", taskQueue: DEFAULT_TASK_QUEUE });
  const { sessionId: session } = await sessions.createSession({});
  const server = sessions.attachSession(session);
  await turn(agent, session, "first " + "word ".repeat(240));

  const generate = mock.model.doGenerate;
  const release = Promise.withResolvers<void>();
  let summarizing = false;
  mock.model.doGenerate = async (options) => {
    summarizing = true;
    await release.promise;
    return await generate(options);
  };
  const active = turn(agent, session, 'call big {"size":4800}');
  const initial = { idempotencyKey: "during-compaction" };
  let before: string;
  try {
    await expect.poll(() => summarizing, { timeout: 10_000 }).toBe(true);
    before = await runId(agent, session);
    expect(await server.reply("Literal during compaction", initial)).toEqual({
      sessionId: session, deliveryId: initial.idempotencyKey,
    });
    await server.emitData("phase", "compacting", { id: "job" });
    expect((await getMessages(client, { agent, session })).some(({ content }) => content === "Literal during compaction")).toBe(false);
  } finally {
    mock.model.doGenerate = generate;
    release.resolve();
  }
  expect(await active).toContainEqual(expect.objectContaining({ type: "context.settled", outcome: "completed" }));
  await expect.poll(() => runId(agent, session), { timeout: 10_000 }).not.toBe(before);
  const reply = (text: string) => ({ role: "assistant", content: text });
  expect((await getMessages(client, { agent, session })).at(-1)).toEqual(reply("Literal during compaction"));

  await server.reply("Duplicate must not post", initial);
  await server.emitData("phase", "resumed", { id: "job" });
  await server.reply("Literal after rollover", { idempotencyKey: "after-rollover" });
  await expect.poll(async () => (await getMessages(client, { agent, session })).slice(-2)).toEqual([
    reply("Literal during compaction"), reply("Literal after rollover"),
  ]);
  const { events } = await eventsFromStart(agent, session);
  expect(events.flatMap(([, event]) => event.type === "message.reply" ? [event.id] : [])).toEqual([
    "during-compaction", "after-rollover",
  ]);
  const data = events.flatMap(([, event]) => event.type === "data.emitted" ? [event] : []);
  expect(data.map(({ kind, value, id, scope }) => ({ kind, value, id, scope }))).toEqual([
    { kind: "phase", value: "compacting", id: "job", scope: undefined },
    { kind: "phase", value: "resumed", id: "job", scope: undefined },
  ]);
});

test.each(["with", "without"] as const)("a delayed streamTurn %s a delivery ID stays on its turn's run", async (kind) => {
  const ref = { agent: "waiter", session: `delayed-stream-${kind}` };
  const auth = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "one" } };
  const { deliveryId } = await submitMessage(client, { ...ref, auth, text: 'call sleep {"seconds":60}' });
  const received: SessionOutput[] = [];
  const reader = streamTurn(client, ref, 0, kind === "with" ? deliveryId : undefined, { signal: AbortSignal.timeout(20_000) });
  for await (const event of reader) {
    received.push(event);
    if (event.type !== "tool.call") continue;
    const first = await runId(ref.agent, ref.session);
    const other = { ...auth, principalId: "bob", attributes: { tenant: "two" } };
    for (let i = 0; i < 6; i++) {
      for await (const _ of sendMessage(client, { ...ref, auth: other, turnPolicy: "queue", text: "say other caller" }));
    }
    expect(await runId(ref.agent, ref.session)).not.toBe(first);
  }
  expect(JSON.stringify(received)).not.toContain("other caller");
  expect(received.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Stopped early") });
});

test("streamTurn follows the session to the run that takes its message", async () => {
  const ref = { agent: "waiter", session: "early-stream" };
  for await (const _ of sendMessage(client, { ...ref, text: "say before" }));
  const first = await runId(ref.agent, ref.session);
  const received: SessionOutput[] = [];
  const reading = (async () => {
    for await (const event of streamTurn(client, ref, 0, "later", { signal: AbortSignal.timeout(20_000) })) received.push(event);
  })();
  for (let i = 0; i < 12 && await runId(ref.agent, ref.session) === first; i++) {
    for await (const _ of sendMessage(client, { ...ref, text: `say filler ${i}` }));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  expect(await runId(ref.agent, ref.session)).not.toBe(first);
  await submitMessage(client, { ...ref, text: "say after", deliveryId: "later" });
  await reading;
  expect(received.at(-1)).toMatchObject({ type: "turn.end", text: "after" });
});

test("a session that is due to continue as new still answers a message that its channel is delivering", async () => {
  const caller = (principalId: string) => ({ authenticator: "test", principalType: "user", principalId, attributes: {} });
  const conversation = channelFrom({ registry, client, taskQueue: DEFAULT_TASK_QUEUE }, "waiter", "gated")("thread");
  const ref = { agent: "waiter", session: "gated:thread" };
  await (await conversation.send("say warmup", { auth: caller("alice") })).result();
  const first = await runId(ref.agent, ref.session);
  const alice = await conversation.send('call sleep {"seconds":3}', { auth: caller("alice") });
  await expect.poll(async () => JSON.stringify(await getMessages(client, ref)), { timeout: 10_000 }).toContain("sleep");
  const bob = await conversation.send("say from bob", { auth: caller("bob") });
  await gate.entered.promise;
  await alice.result();
  const delivered = async () => (await client.workflow.getHandle(sessionWorkflowId(ref), first).fetchHistory()).events
    ?.filter((event) => event.activityTaskCompletedEventAttributes).length;
  let settled: number | undefined;
  while (settled !== (settled = await delivered())) await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(await runId(ref.agent, ref.session)).toBe(first);
  gate.release.resolve();
  const timeout = new Promise((resolve) => setTimeout(resolve, 15_000, "stuck"));
  expect(await Promise.race([bob.result(), timeout])).toMatchObject({ reply: "from bob" });
  await expect.poll(() => runId(ref.agent, ref.session), { timeout: 10_000 }).not.toBe(first);
}, 60_000);
