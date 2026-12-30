import type { AddressInfo } from "node:net";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { Client as TemporalClient } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import type { PollInput } from "@temporalio/workflow-streams/workflow";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createTeveRouteHandlers, eveChannel } from "../src/channels/eve.js";
import { createChannelHandler } from "../src/channels/host.js";
import { sessionOperations, withSessionHost } from "../src/channels/session.js";
import { attachRouteSessionCreator, SessionNotActiveError, type RouteHandlerArgs } from "../src/channels/shims/channel.js";
import { serveChannels } from "../src/channels/server.js";
import { claimTool, emitData, getMessages, pendingInteractions, sendMessage, sessionStreamOffset, sessionWorkflowId, submitMessage, submitToolResult } from "../src/client.js";
import { createTeveHttpClient, createToolClaim, type ClientToolDeclaration } from "../src/http-client.js";
import { temporalCliPath } from "../src/connect.js";
import { CLEAR_UPDATE, DEFAULT_TASK_QUEUE, EMIT_DATA_UPDATE, MESSAGE_UPDATE, STREAM_ITEMS_QUERY } from "../src/types.js";
import { Client as EveClient, SessionStore, transcriptOf } from "../src/vendor/eve/client/index.js";
import { detachSessionStore } from "../src/vendor/eve/client/session-store.js";
import { openStreamBody } from "../src/vendor/eve/client/open-stream.js";
import { EVE_MESSAGE_STREAM_VERSION, EVE_STREAM_VERSION_HEADER } from "../src/vendor/eve/protocol/session-http.js";
import { DEVELOPMENT_WORKFLOW_SECRET_ENV } from "../src/vendor/eve/internal/application/dev-transport.js";
import { stampDevelopmentClientAddress } from "../src/vendor/eve/internal/http/dev-client-address.js";
import { localDev, none } from "../src/vendor/eve/public/channels/auth.js";
import type { SessionStreamEvent } from "../src/vendor/eve/protocol/session-event.js";
import { createStreamChecker } from "../src/vendor/eve/protocol/session-events/checker.js";
import { activeTurn, data as dataRows, emptySessionView, foldEvents, latestData } from "../src/vendor/eve/public/events/index.js";
import type { StoredLine } from "../src/vendor/eve/protocol/session-events/envelope.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider, NO_SUMMARY } from "./mock-model.js";
import { CHECKPOINT_MARKER } from "../src/compaction.js";

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let worker: Worker;
let registry: AgentRegistry;
let running: Promise<void>;
let server: Server;
let waiterServer: Server;
let eve: EveClient;
let waiter: EveClient;
let baseUrl: string;

// The offsets from which the main server's routes read each session's stream, and the sessions they describe.
const streamReads: [workflowId: string, from: number][] = [];
const describes: string[] = [];

const urlOf = (listening: Server) => `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  process.env.TEVE_DEV = "1";
  root = copyFixture();
  writeFileSync(path.join(root, "agents/waiter/agent.ts"), 'export default { model: "mock", allowClientTools: true };');
  const emitterDir = path.join(root, "agents/emitter/hooks");
  mkdirSync(emitterDir, { recursive: true });
  writeFileSync(path.join(root, "agents/emitter/agent.ts"), 'export default { model: "mock" };');
  writeFileSync(path.join(root, "agents/emitter/instructions.md"), "You are a test agent.");
  writeFileSync(
    path.join(emitterDir, "follow-ups.ts"),
    `import { defineHook } from "@nautilusengineering/teve/hooks";
export default defineHook({
  events: {
    "turn.settled": (event, ctx) => {
      if (event.data.outcome !== "completed") return;
      ctx.emitData("follow_ups", { items: ["Ask about " + event.data.turnId] }, { id: "chips" });
    },
  },
});`,
  );
  const dynamic = path.join(root, "agents/dynamic-client");
  mkdirSync(path.join(dynamic, "tools"), { recursive: true });
  writeFileSync(path.join(dynamic, "instructions.md"), "Use the tool requested by the test.");
  writeFileSync(path.join(dynamic, "agent.ts"), 'export default { model: "mock-vip", dynamicDefinitions: "step", allowClientTools: true };');
  writeFileSync(path.join(dynamic, "tools/resolved.ts"), `
    import { defineDynamic } from "@nautilusengineering/teve";
    export default defineDynamic(() => ({
      local_answer: { description: "An authored tool", inputSchema: { type: "object" }, execute: () => "authored" },
      review_draft: {
        description: "Review a draft.",
        inputSchema: { type: "object", properties: { draft: { type: "string" } }, required: ["draft"] },
        approval: () => "user-approval",
        execute: ({ draft }) => ({ published: draft }),
      },
    }));
  `);
  const turnTools = path.join(root, "agents/turn-tools");
  cpSync(dynamic, turnTools, { recursive: true });
  writeFileSync(path.join(turnTools, "agent.ts"), 'export default { model: "mock", dynamicDefinitions: "turn" };');
  writeFileSync(path.join(root, "agents/waiter/tools/gate.ts"), `
    export default {
      description: "Keep a draft pending for review.",
      inputSchema: { type: "object", properties: { draft: { type: "string" } }, required: ["draft"] },
      approval: { request: () => true, prompt: ({ input }) => "Publish " + input.draft + "?" },
      execute: ({ draft }) => ({ published: draft }),
    };
  `);
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  const { client } = environment;
  const recording = new TemporalClient({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      query(input, next) {
        if (input.queryType === STREAM_ITEMS_QUERY) {
          const [{ from_offset }] = input.args as [PollInput];
          streamReads.push([input.workflowExecution.workflowId, from_offset]);
        }
        return next(input);
      },
      describe(input, next) {
        describes.push(input.workflowExecution.workflowId);
        return next(input);
      },
    }] },
  });
  server = await serveChannels(createChannelHandler({ registry, client: recording, devAgent: "weather" }), 0, "127.0.0.1");
  baseUrl = urlOf(server);
  eve = new EveClient({ baseUrl });
  waiterServer = await serveChannels(createChannelHandler({ registry, client, devAgent: "waiter" }), 0, "127.0.0.1");
  waiter = new EveClient({ baseUrl: urlOf(waiterServer) });
});

afterAll(async () => {
  delete process.env.TEVE_DEV;
  server.close();
  waiterServer.close();
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const typesOf = (events: SessionStreamEvent[]) => events.map((event) => event.type).filter((type) => type !== "content.delta");

test("session data supports authenticated operation sessions and checks the caller scope", async () => {
  const { session } = await eve.sessions.create({ operationId: "operation-data" });
  const host = { client: environment.client, channel: "eve", agent: "weather", taskQueue: DEFAULT_TASK_QUEUE };
  const server = sessionOperations(host).attachSession(session.id);
  const other = { authenticator: "test", principalType: "user", principalId: "different-owner", attributes: {} };
  await expect(server.emitData("note", "private", { auth: other })).rejects.toBeInstanceOf(SessionNotActiveError);
  await server.emitData("note", "ready");
  expect((await session.snapshot()).events.at(-1)).toMatchObject({
    type: "data.emitted", data: { kind: "note", value: "ready" },
  });
});

test("operationId retries a lost create response without sending a different first message", async () => {
  const operationId = "lost-create-result";
  const nativeFetch = globalThis.fetch;
  let acceptedId: string | null = null;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const response = await nativeFetch(url, init);
    if (acceptedId === null && init?.method === "POST" && new URL(String(url)).pathname === "/eve/v1/session") {
      acceptedId = response.headers.get("x-eve-session-id");
      await response.body?.cancel();
      throw new TypeError("Lost create response");
    }
    return response;
  });
  try {
    await expect(eve.sessions.create({ message: "created once", operationId })).rejects.toThrow("Lost create response");
  } finally {
    fetch.mockRestore();
  }
  const { session, delivery } = await eve.sessions.create({ message: "a different body", operationId });
  await expect(delivery.result()).resolves.toMatchObject({ reply: "You said: created once" });
  expect(session.id).toBe(acceptedId);
  expect(transcriptOf((await session.snapshot()).events).messages.map(({ text }) => text)).toEqual([
    "created once", "You said: created once",
  ]);
});

test("operationId gives concurrent first-message creates one delivery", async () => {
  const body = { message: "concurrent first turn", operationId: "concurrent-create" };
  const results = await Promise.all(Array.from({ length: 4 }, () => eve.sessions.create(body)));
  const { session, delivery } = results[0]!;
  expect(new Set(results.map((result) => result.session.id))).toEqual(new Set([session.id]));
  expect(new Set(results.map((result) => result.delivery.deliveryId))).toEqual(new Set([delivery.deliveryId]));
  await delivery.result();
  expect((await session.snapshot()).events.filter(({ type }) => type === "delivery.consumed")).toHaveLength(1);
});

test("operationId retries an idle create before sending and can be reused after the session ends", async () => {
  const operationId = "idle-retry";
  const { session: idle } = await eve.sessions.create({ operationId });
  const { session: reattached } = await eve.sessions.create({ operationId });
  expect(reattached.id).toBe(idle.id);
  const changedBody = await eve.sessions.create({ operationId, message: "a create retry cannot turn idle into a send" });
  expect(changedBody.session.id).toBe(idle.id);
  expect(transcriptOf((await idle.snapshot()).events).messages).toEqual([]);
  await expect((await reattached.send("first actual message")).result()).resolves
    .toMatchObject({ reply: "You said: first actual message" });
  const handle = environment.client.workflow.getHandle(sessionWorkflowId({ agent: "weather", session: idle.id }));
  const before = (await handle.describe()).runId;
  expect((await fetch(`${baseUrl}/eve/v1/session/${idle.id}/end`, { method: "POST" })).status).toBe(200);
  const { session: reopened, delivery } = await eve.sessions.create({ operationId, message: "fresh execution" });
  const after = await environment.client.workflow.getHandle(sessionWorkflowId({ agent: "weather", session: reopened.id })).describe();
  expect(after.runId).not.toBe(before);
  await expect(delivery.result()).resolves.toMatchObject({ reply: "You said: fresh execution" });
  expect(transcriptOf((await reopened.snapshot()).events).messages.map(({ text }) => text)).toEqual([
    "fresh execution", "You said: fresh execution",
  ]);
});

test("the bundled client creates an anonymous session when no operationId is configured", async () => {
  const host = { client: environment.client, channel: "eve", agent: "weather", taskQueue: DEFAULT_TASK_QUEUE };
  const route = eveChannel({ auth: none() }).routes.find(({ method, path }) => method === "POST" && path === "/eve/v1/session")!;
  const operations = sessionOperations(host);
  const args = attachRouteSessionCreator({} as RouteHandlerArgs, operations.createSession);
  const anonymous = await serveChannels(async (request) => withSessionHost(host, () => route.handler(request, args)), 0, "127.0.0.1");
  try {
    const client = new EveClient({ baseUrl: urlOf(anonymous) });
    const { session } = await client.sessions.create();
    expect(session.id).toMatch(/^eve-[0-9a-f-]+$/);
    await expect(client.sessions.create({ operationId: "requires-auth" })).rejects.toMatchObject({ status: 400 });
  } finally {
    anonymous.close();
  }
});

test("operationId and the resulting session routes are scoped to the verified caller tuple", async () => {
  let revoked = false;
  const { POST, GET } = createTeveRouteHandlers({
    agent: "weather",
    client: environment.client,
    auth: (request) => ({
      authenticator: "test", principalType: "user", principalId: "shared-test-user",
      issuer: request.headers.get("issuer") ?? "issuer-a", subject: "subject",
      attributes: { tenant: request.headers.get("tenant") ?? "a" },
    }),
    sessions: { create: () => {}, canAccess: () => !revoked },
  });
  const url = "https://teve.test/eve/v1/session";
  const create = (tenant: string, issuer = "issuer-a") => POST(new Request(url, {
    method: "POST", headers: { tenant, issuer }, body: JSON.stringify({ operationId: "shared" }),
  }));
  const first = await create("a");
  const sessionId = first.headers.get("x-eve-session-id")!;
  expect((await create("a")).headers.get("x-eve-session-id")).toBe(sessionId);
  expect((await create("b")).headers.get("x-eve-session-id")).not.toBe(sessionId);
  expect((await create("a", "issuer-b")).headers.get("x-eve-session-id")).not.toBe(sessionId);
  expect((await GET(new Request(`${url}/${sessionId}/stream?follow=false`, { headers: { tenant: "b" } }))).status).toBe(409);
  revoked = true;
  expect((await create("a")).status).toBe(409);
});

test("eve's client starts a session, and reads the tool call and the reply of its first message", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "weather in Paris" });

  const events: SessionStreamEvent[] = [];
  for await (const event of delivery.stream()) events.push(event);

  expect(session.id).toMatch(/^eve-/);
  expect(typesOf(events)).toEqual([
    "delivery.admitted",
    "turn.started",
    "delivery.consumed",
    "model.requested",
    "model.started",
    "model.settled",
    "usage.recorded",
    "call.requested",
    "call.started",
    "call.settled",
    "model.requested",
    "model.started",
    "model.settled",
    "usage.recorded",
    "content.completed",
    "turn.settled",
    "delivery.settled",
  ]);
  const streamed = events.flatMap((event) => (event.type === "content.delta" ? [event.data.delta] : [])).join("");
  expect(streamed).toContain('"city":"Paris"');
});

test("clientContext reaches every step of one eve turn without entering the transcript", async () => {
  const before = mock.model.doStreamCalls.length;
  const { session, delivery } = await eve.sessions.create({ message: "weather in Paris", clientContext: { route: "/weather" } });
  await delivery.result();
  const calls = mock.model.doStreamCalls.slice(before);
  expect(calls).toHaveLength(2);
  for (const { prompt } of calls) {
    expect(prompt).toContainEqual(expect.objectContaining({
      role: "user", content: [expect.objectContaining({ text: 'Client context:\n{"route":"/weather"}' })],
    }));
  }
  await (await session.send("second", { clientContext: ["new page", "two tabs"] })).result();
  const second = JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt);
  expect(second).not.toContain("/weather");
  expect(second).toContain("new page");
  expect(second).toContain("two tabs");
  await (await session.send("third")).result();
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt)).not.toContain("Client context:");
  expect(JSON.stringify(await getMessages(environment.client, { agent: "weather", session: session.id }))).not.toContain("Client context:");
});

test("context sent with a question answer or approval applies to the resumed turn", async () => {
  for (const message of ['call ask_question {"question":"Which city?"}', 'call gate {"draft":"review"}']) {
    const { session, delivery } = await waiter.sessions.create({ message, clientContext: "before pause" });
    const [open] = (await delivery.result()).interactions;
    expect(open).toBeDefined();
    const answer = open!.request.kind === "approval" ? { optionId: "approve" } : { text: "Paris" };
    const response = await session.respond([{ interactionId: open!.interactionId, ...answer }], { clientContext: "resumed page" });
    await response.result();
    await waitForSessionEvent(environment.client, sessionWorkflowId({ agent: "waiter", session: session.id }), (event) => event.type === "turn.end");
    const prompt = JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt);
    expect(prompt).toContain("resumed page");
    expect(prompt).toContain("before pause");
    await (await session.send("another request")).result();
    const users = mock.model.doStreamCalls.at(-1)?.prompt.filter(({ role }) => role === "user");
    expect(JSON.stringify(users)).not.toContain("Client context:");
  }
});

test.each([
  { clientContext: true }, { clientContext: [""] }, { clientContext: ["ok", 2] },
  { clientContext: "é".repeat(32768) }, { clientContext: Array(33).fill("ok") },
  { clientContext: "test", ephemeralContext: ["duplicate"] },
])("rejects invalid or ambiguous client context before session creation %#", async (context) => {
  const response = await fetch(`${baseUrl}/eve/v1/session`, { method: "POST", body: JSON.stringify({ message: "test", ...context }) });
  expect(response.status).toBe(400);
});

test("a second message continues the same session, and its result has the reply", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "first" });
  expect(await delivery.result()).toMatchObject({ outcome: "handled", reply: "You said: first" });

  const second = await session.send("second");

  expect(await second.result()).toMatchObject({ outcome: "handled", reply: "You said: second", sessionId: session.id });
  expect(transcriptOf((await session.snapshot()).events).messages).toEqual([
    { role: "user", text: "first" },
    { role: "assistant", text: "You said: first" },
    { role: "user", text: "second" },
    { role: "assistant", text: "You said: second" },
  ]);
});

async function read(sessionId: string, startIndex: number) {
  const response = await fetch(`${baseUrl}/eve/v1/session/${sessionId}/stream?follow=false&startIndex=${startIndex}`);
  const lines: [index: number, said: string][] = [];
  let next = startIndex;
  for (const text of (await response.text()).split("\n").filter((line) => line !== "")) {
    const record = JSON.parse(text) as { $eve?: string; next?: number; facts?: unknown; progress?: unknown };
    if (record.$eve === "position") next = Math.max(next, record.next as number);
    else if (record.$eve === undefined) lines.push([next++, JSON.stringify(record.facts ?? record.progress)]);
  }
  return { tail: Number(response.headers.get("x-eve-stream-tail-index")), lines, next };
}

async function twoTurns() {
  const { session, delivery } = await eve.sessions.create({ message: "weather in Paris" });
  await delivery.result();
  await (await session.send("second")).result();
  return session.id;
}

test("a reader that connects later gets the same lines from any index", async () => {
  const sessionId = await twoTurns();
  const all = await read(sessionId, 0);

  expect(all.next).toBe(all.tail + 1);
  expect(all.lines.length).toBeGreaterThan(8);
  for (let index = 1; index <= all.tail + 1; index++) {
    const later = await read(sessionId, index);
    expect(later.lines, `from index ${index}`).toEqual(all.lines.filter(([at]) => at >= index));
    expect(later.tail).toBe(all.tail);
    expect(later.next).toBe(all.next);
  }
});

test("a reader that connects in the second turn reads the stream from that turn, not from the session's start", async () => {
  const sessionId = await twoTurns();
  const all = await read(sessionId, 0);
  const [secondTurn] = all.lines.filter(([, said]) => said.includes('"turn.started"')).map(([index]) => index - 1).slice(1);
  expect(secondTurn).toBeGreaterThan(0);

  const workflowId = sessionWorkflowId({ agent: "weather", session: sessionId });
  const readsFrom = () => streamReads.flatMap(([id, from]) => (id === workflowId ? [from] : []));
  const before = readsFrom().length;

  const from = all.lines.find(([index]) => index > (secondTurn as number) + 1)?.[0] as number;
  const later = await read(sessionId, from);

  expect(later.lines).toEqual(all.lines.filter(([at]) => at >= from));
  expect(readsFrom().slice(before)).toEqual([secondTurn]);

  const atEnd = await read(sessionId, all.tail + 1);
  expect(atEnd.lines).toEqual([]);
  expect(readsFrom().slice(before + 1)).toEqual([]);
});

test("a stream whose client leaves stops reading the session", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "idle" });
  await delivery.result();
  const workflowId = sessionWorkflowId({ agent: "weather", session: session.id });
  const described = () => describes.filter((id) => id === workflowId).length;
  const leave = new AbortController();
  const response = await fetch(`${baseUrl}/eve/v1/session/${session.id}/stream`, { signal: leave.signal });
  expect(response.ok).toBe(true);
  await expect.poll(described).toBeGreaterThan(0);

  leave.abort();
  await setTimeout(500);
  const afterLeaving = described();
  await setTimeout(2_000);

  expect(described()).toBe(afterLeaving);
});

test("legacy HTTP create, send and clear return at Update acceptance", async () => {
  const result = vi.fn(() => new Promise<never>(() => {}));
  type Options = { args?: unknown[] };
  const startUpdateWithStart = vi.fn(async (_update: string, _options: Options) => ({ result }));
  const startUpdate = vi.fn(async (_update: string, _options: Options) => ({ result }));
  const executeUpdate = vi.fn(async () => { throw new Error("The old clear has not completed."); });
  const describe = vi.fn(async () => ({ status: { name: "RUNNING" } }));
  const client = { workflow: {
    startUpdateWithStart, getHandle: () => ({ startUpdate, executeUpdate, describe }),
  } } as unknown as TemporalClient;
  const handle = createChannelHandler({ registry, client, devAgent: "weather" });
  const post = async (path: string, body: unknown) => {
    const response = await handle(new Request(`http://localhost/eve/v1/session${path}`, {
      method: "POST", body: JSON.stringify(body),
    }), { ip: "127.0.0.1" });
    expect(response?.status).toBe(200);
    return await response!.json() as { sessionId: string; status?: string };
  };

  const { sessionId } = await post("", { message: "first" });
  await post(`/${sessionId}`, { message: "next", idempotencyKey: "next" });
  await post(`/${sessionId}/clear`, {});
  expect(await post(`/${sessionId}`, { answers: null })).toMatchObject({ status: "ready" });

  expect(startUpdateWithStart).toHaveBeenCalledWith(MESSAGE_UPDATE, expect.objectContaining({
    waitForStage: "ACCEPTED", args: [expect.objectContaining({ text: "first" })],
  }));
  expect(startUpdate).toHaveBeenNthCalledWith(1, MESSAGE_UPDATE, expect.objectContaining({
    waitForStage: "ACCEPTED", updateId: "next", args: [expect.objectContaining({ text: "next" })],
  }));
  expect(startUpdate).toHaveBeenNthCalledWith(2, CLEAR_UPDATE, {
    waitForStage: "ACCEPTED", updateId: expect.stringMatching(/^clear_/),
  });
  for (const mock of [startUpdateWithStart, startUpdate]) {
    const input = mock.mock.calls[0]?.[1].args?.[0];
    expect(input).not.toHaveProperty("admissionOnly");
    expect(input).not.toHaveProperty("interactionTransport");
  }
  expect(result).not.toHaveBeenCalled();
  expect(executeUpdate).not.toHaveBeenCalled();
}, 5000);

test("health and stream route discovery do not resolve the agent", async () => {
  const { session } = await eve.sessions.create({});
  const get = vi.spyOn(registry, "get");
  try {
    expect((await fetch(`${baseUrl}/eve/v1/health`)).status).toBe(200);
    expect((await read(session.id, 0)).lines[0]?.[1]).toContain("session.started");
    expect(get).not.toHaveBeenCalled();
  } finally {
    get.mockRestore();
  }
});

test("a message to a session that never started gets eve's 409", async () => {
  const response = await fetch(`${baseUrl}/eve/v1/session/eve-missing`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "hello" }),
  });

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ ok: false, code: "session_not_active" });
});

test("ending a session closes its stream with a session.ended line", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "bye" });
  await delivery.result();

  const end = await fetch(`${baseUrl}/eve/v1/session/${session.id}/end`, { method: "POST" });
  expect(await end.json()).toMatchObject({ ok: true });

  const response = await fetch(`${baseUrl}/eve/v1/session/${session.id}/stream`);
  const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(lines.at(-2)).toMatchObject({ facts: [{ type: "session.ended" }] });
  expect(lines.at(-1)).toEqual({ $eve: "stream.ended" });
});

test("a question ends the message's delivery, and the answer from eve's client continues the turn", async () => {
  const colors = {
    question: "Which color?",
    options: [
      { label: "Red", description: "A warm color." },
      { label: "Blue", description: "A cool color." },
    ],
  };
  const { session, delivery } = await waiter.sessions.create({ message: `call ask_question ${JSON.stringify(colors)}` });

  const asked = await delivery.result();
  expect(asked).toMatchObject({ outcome: "awaiting-input", reply: undefined });
  const [question] = asked.interactions;
  expect(question?.request).toMatchObject({ kind: "question", prompt: "Which color?" });
  const blue = question?.request.options?.find((option) => option.label === "Blue");
  expect(blue).toBeDefined();

  const answered = await session.respond([{ interactionId: question?.interactionId as string, optionId: blue?.id as string }]);

  expect(await answered.result()).toMatchObject({
    outcome: "handled",
    reply: 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}',
  });
});

test("a file part with an https URL reaches the model, and a file that came as bytes becomes a note", async () => {
  const { delivery } = await eve.sessions.create({
    message: [
      { type: "text", text: "read these" },
      { type: "file", mediaType: "application/pdf", filename: "report.pdf", data: "https://example.com/report.pdf" },
      { type: "file", mediaType: "text/plain", filename: "note.txt", data: Buffer.from("hello").toString("base64") },
    ],
  });
  expect(await delivery.result()).toMatchObject({ outcome: "handled" });

  const content = (mock.model.doStreamCalls.at(-1)?.prompt ?? []).flatMap((entry) => (entry.role === "user" ? entry.content : []));
  expect(content.at(-2)).toEqual({
    type: "text",
    text: "read these\nThe file note.txt was not passed on. teve takes a file by reference only.",
  });
  expect(content.at(-1)).toMatchObject({ type: "file", mediaType: "application/pdf", filename: "report.pdf", data: { type: "url" } });
});

test("eve's client cancels a turn, and the stream says which cancel stopped it", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: 'call sleep {"seconds":600}' });
  for await (const event of delivery.stream()) {
    if (event.type === "call.started") break;
  }

  const cancel = await session.cancel();

  const facts: SessionStreamEvent[] = [];
  for await (const event of cancel.stream()) facts.push(event);
  const of = <T extends SessionStreamEvent["type"]>(type: T) =>
    facts.filter((event): event is Extract<SessionStreamEvent, { type: T }> => event.type === type);
  expect(of("call.settled").at(-1)?.data).toMatchObject({ outcome: "interrupted", reason: "turn-cancelled" });
  expect(of("turn.settled").at(-1)?.data).toMatchObject({ outcome: "cancelled", cause: { deliveryId: cancel.deliveryId } });
  expect(of("delivery.settled").at(-1)?.data).toMatchObject({ deliveryId: cancel.deliveryId, outcome: "applied" });

  expect(await (await session.send("still here")).result()).toMatchObject({ reply: "You said: still here" });

  const idle = await session.cancel();
  const ignored: SessionStreamEvent[] = [];
  for await (const event of idle.stream()) ignored.push(event);
  expect(ignored.at(-1)).toMatchObject({ type: "delivery.settled", data: { deliveryId: idle.deliveryId, outcome: "ignored" } });
});

test("a second cancel of one turn ends too, so eve's client is not left busy", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: "hang" });
  for await (const event of delivery.stream()) {
    if (event.type === "content.delta") break;
  }

  const [first, second] = await Promise.all([session.cancel(), session.cancel()]);

  const outcomes = await Promise.all(
    [first, second].map(async (cancel) => {
      let outcome: string | undefined;
      for await (const event of cancel.stream()) {
        if (event.type === "delivery.settled" && event.data.deliveryId === cancel.deliveryId) outcome = event.data.outcome;
      }
      return outcome;
    })
  );
  expect(outcomes.toSorted()).toEqual(["applied", "ignored"]);
});

test("eve's client clears a session, and the conversation starts over from the next message", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "first" });
  await delivery.result();

  const clear = await session.clear();

  const facts: SessionStreamEvent[] = [];
  for await (const event of clear.stream()) facts.push(event);
  expect(facts.map((event) => [event.type, event.data])).toEqual([
    ["delivery.admitted", expect.objectContaining({ deliveryId: clear.deliveryId })],
    ["context.started", { changeId: clear.deliveryId, kind: "clear", cause: { deliveryId: clear.deliveryId } }],
    ["context.settled", { changeId: clear.deliveryId, kind: "clear", outcome: "completed", selects: null }],
    ["delivery.settled", { deliveryId: clear.deliveryId, outcome: "applied" }],
  ]);
  expect(await getMessages(environment.client, { agent: "weather", session: session.id })).toEqual([]);

  expect(await (await session.send("second")).result()).toMatchObject({ reply: "You said: second", sessionId: session.id });
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt)).not.toContain("first");
  const { events } = await session.snapshot();
  expect(events.flatMap((event) => (event.type === "turn.started" ? [event.data.follows] : []))).toEqual([null, null]);
  expect(transcriptOf(events).messages).toEqual([
    { role: "user", text: "second" },
    { role: "assistant", text: "You said: second" },
  ]);

  const all = await read(session.id, 0);
  for (let index = 1; index <= all.tail + 1; index++) {
    expect((await read(session.id, index)).lines, `from index ${index}`).toEqual(all.lines.filter(([at]) => at >= index));
  }
});

test("eve's HTTP stream carries model runs, reasoning, and abandoned retries cleanly and resumes from any index", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "think and check again" });
  const events: SessionStreamEvent[] = [];
  for await (const event of delivery.stream()) events.push(event);

  expect(events.filter((e) => e.type === "model.settled").map((e) => e.data)).toEqual([
    { runId: "turn_0:run_0", outcome: "abandoned" },
    { runId: "turn_0:run_1", outcome: "completed", finishReason: "tool-calls" },
    { runId: "turn_0:run_2", outcome: "completed", finishReason: "stop" },
  ]);
  expect(events.filter((e) => e.type === "content.delta" && e.data.kind === "reasoning").length).toBeGreaterThanOrEqual(2);
  expect(events.filter((e) => e.type === "content.completed").map((e) => [e.data.kind, e.data.phase, e.data.value])).toEqual([
    ["reasoning", "narration", "Checking Paris weather."],
    ["text", "narration", "Let me check."],
    ["text", "reply", expect.stringContaining('"city":"Paris"')],
  ]);

  const raw = await (await fetch(`${baseUrl}/eve/v1/session/${session.id}/stream?follow=false&startIndex=0`)).text();
  const checker = createStreamChecker();
  let position = 0;
  for (const text of raw.split("\n").filter((line) => line !== "")) {
    const record = JSON.parse(text) as { $eve?: string; next?: number } & StoredLine;
    if (record.$eve === "position") {
      position = Math.max(position, record.next as number);
      continue;
    }
    if (record.$eve !== undefined) continue;
    expect(checker.check(record, position++)).toEqual([]);
  }

  const all = await read(session.id, 0);
  for (let index = 1; index <= all.tail + 1; index++) {
    expect((await read(session.id, index)).lines, `from index ${index}`).toEqual(all.lines.filter(([at]) => at >= index));
  }
});

test("eve's client clears a session while a turn runs, and the stream says that the clear stopped the turn", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: 'call sleep {"seconds":600}' });
  for await (const event of delivery.stream()) {
    if (event.type === "call.started") break;
  }

  const clear = await session.clear();

  const facts: SessionStreamEvent[] = [];
  for await (const event of clear.stream()) facts.push(event);
  const of = <T extends SessionStreamEvent["type"]>(type: T) =>
    facts.filter((event): event is Extract<SessionStreamEvent, { type: T }> => event.type === type);
  expect(of("turn.settled").at(-1)?.data).toMatchObject({ outcome: "cancelled", cause: { deliveryId: clear.deliveryId } });
  expect(typesOf(facts).slice(-3)).toEqual(["context.started", "context.settled", "delivery.settled"]);
  expect(of("delivery.admitted").filter((event) => event.data.deliveryId === clear.deliveryId)).toHaveLength(1);
  expect(of("delivery.settled").at(-1)?.data).toEqual({ deliveryId: clear.deliveryId, outcome: "applied" });

  expect(await (await session.send("still here")).result()).toMatchObject({ reply: "You said: still here" });
  expect(transcriptOf((await session.snapshot()).events).messages).toEqual([
    { role: "user", text: "still here" },
    { role: "assistant", text: "You said: still here" },
  ]);
});

test("eve compacts below the threshold without creating a turn or changing the visible transcript", async () => {
  const { session, delivery } = await eve.sessions.create({ message: "hello" });
  await delivery.result();
  const before = transcriptOf((await session.snapshot()).events).messages;
  const compact = await session.compact();
  const facts: SessionStreamEvent[] = [];
  for await (const event of compact.stream()) facts.push(event);
  const { deliveryId } = compact;
  expect(facts.map((event) => [event.type, event.data])).toEqual([
    ["delivery.admitted", { deliveryId, source: { control: "compact" } }],
    ["context.started", { changeId: deliveryId, kind: "compaction", cause: { deliveryId } }],
    ["context.settled", { changeId: deliveryId, kind: "compaction", outcome: "completed" }],
    ["delivery.settled", { deliveryId, outcome: "applied" }],
  ]);
  const messages = await getMessages(environment.client, { agent: "weather", session: session.id });
  expect(messages[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  expect(transcriptOf((await session.snapshot()).events).messages).toEqual(before);
  expect(await (await session.send("again")).result()).toMatchObject({ reply: "You said: again" });
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt)).toContain(CHECKPOINT_MARKER);
  const all = await read(session.id, 0);
  for (let index = 1; index <= all.tail + 1; index++) {
    expect((await read(session.id, index)).lines).toEqual(all.lines.filter(([at]) => at >= index));
  }
});

test("compacting an empty session settles without a context change or model request", async () => {
  const { session } = await eve.sessions.create({});
  const count = mock.model.doGenerateCalls.length;
  const compact = await session.compact();
  const facts: SessionStreamEvent[] = [];
  for await (const event of compact.stream()) facts.push(event);
  expect(typesOf(facts)).toEqual(["delivery.admitted", "delivery.settled"]);
  expect(facts.at(-1)?.data).toMatchObject({ outcome: "applied" });
  expect(mock.model.doGenerateCalls).toHaveLength(count);
});

test("a summary failure settles the control and leaves the session usable", async () => {
  const { session, delivery } = await eve.sessions.create({ message: NO_SUMMARY });
  await delivery.result();
  const ref = { agent: "weather", session: session.id };
  const before = await getMessages(environment.client, ref);
  expect(await (await session.compact()).result()).toMatchObject({ outcome: "failed", status: "failed" });
  expect(await getMessages(environment.client, ref)).toEqual(before);
  expect(await (await session.send("again")).result()).toMatchObject({ reply: "You said: again" });
});

test("a single compact waits for a running turn without interrupting it", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: "hang" });
  for await (const event of delivery.stream()) {
    if (event.type === "content.delta") break;
  }
  const count = mock.model.doGenerateCalls.length;
  const compact = await session.compact();
  try {
    const http = createTeveHttpClient(waiter);
    await expect(http.compactSession(session.id)).rejects.toMatchObject({ status: 409 });
    expect(mock.model.doGenerateCalls).toHaveLength(count);
  } finally {
    await session.cancel();
  }
  expect(await compact.result()).toMatchObject({ outcome: "applied" });
  expect(mock.model.doGenerateCalls).toHaveLength(count + 1);
});

test("the routes reach only the sessions that the channel started", async () => {
  const thread = { agent: "weather", session: "chat:test:t-1" };
  for await (const _ of sendMessage(environment.client, { ...thread, text: "in the thread" })) {
  }
  const path = `${baseUrl}/eve/v1/session/${encodeURIComponent(thread.session)}`;

  const stream = await fetch(`${path}/stream?follow=false`);
  const sent = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: '{"message":"from outside"}' });
  const ended = await fetch(`${path}/end`, { method: "POST" });

  const compacted = await fetch(`${path}/compact`, { method: "POST" });

  for (const response of [stream, sent, ended, compacted]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "session_not_active" });
  }
  const conversation = JSON.stringify(await getMessages(environment.client, thread));
  expect(conversation).toContain("in the thread");
  expect(conversation).not.toContain("from outside");
});

test("a file part with no media type is refused before a session starts", async () => {
  const response = await fetch(`${baseUrl}/eve/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: [{ type: "file", data: "https://example.com/report.pdf" }] }),
  });

  expect(response.status).toBe(400);
  expect(response.headers.get("x-eve-session-id")).toBeNull();
});

test("the server signs the caller's real address, so a caller cannot name another", async () => {
  const secret = "test-secret";
  const signed = (address: string) => {
    const headers = new Headers();
    stampDevelopmentClientAddress(headers, address, secret);
    return headers;
  };
  process.env[DEVELOPMENT_WORKFLOW_SECRET_ENV] = secret;
  try {
    const remote = new Request(`${baseUrl}/eve/v1/session`, { method: "POST", headers: signed("203.0.113.9") });
    expect(await localDev()(remote)).toBeNull();

    const response = await fetch(`${baseUrl}/eve/v1/session`, { method: "POST", headers: signed("203.0.113.9") });
    expect(response.status).toBe(200);
  } finally {
    delete process.env[DEVELOPMENT_WORKFLOW_SECRET_ENV];
  }
});

test("the default channel accepts a caller on this machine, and only while teve dev runs", async () => {
  const create = (headers: Record<string, string> = {}) => fetch(`${baseUrl}/eve/v1/session`, { method: "POST", headers });

  const fromAnotherSite = await create({ origin: "https://example.com" });
  expect(fromAnotherSite.status).toBe(401);

  delete process.env.TEVE_DEV;
  try {
    const refused = await create();
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe("Bearer");
    expect(await refused.json()).toMatchObject({ ok: false, code: "unauthorized" });
    expect(await (await fetch(`${baseUrl}/eve/v1/health`)).json()).toEqual({ ok: true, status: "ready" });
  } finally {
    process.env.TEVE_DEV = "1";
  }
});

test("channels/eve.ts says who may call the routes, and teve start serves them", async () => {
  const project = copyFixture();
  cpSync(path.join(import.meta.dirname, "fixtures/channels/eve.ts"), path.join(project, "agents/echo/channels/eve.ts"));
  const registry = new AgentRegistry(project);
  expect(await registry.load()).toEqual([]);
  const handler = createChannelHandler({ registry, client: environment.client });
  const started = await serveChannels(handler, 0, "127.0.0.1");
  try {
    expect(handler.routes()).toContain("POST /eve/v1/session/:sessionId");

    const refused = await fetch(`${urlOf(started)}/eve/v1/session`, { method: "POST" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe('Basic realm="eve", charset="UTF-8"');
    const stream = await fetch(`${urlOf(started)}/eve/v1/session/eve-any/stream`);
    expect(stream.status).toBe(401);

    const caller = new EveClient({
      baseUrl: urlOf(started),
      auth: { basic: { username: "caller", password: "secret" } },
    });
    const { session, delivery } = await caller.sessions.create({ message: "hello" });
    expect(await delivery.result()).toMatchObject({ outcome: "handled", reply: "You said: hello" });
    expect(session.id).toMatch(/^eve-/);

    const dev = createChannelHandler({ registry, client: environment.client, devAgent: "weather" });
    const routes = dev.routes();
    expect(routes.filter((route) => route === "POST /eve/v1/session")).toHaveLength(1);
    const created = await dev(new Request("http://127.0.0.1/eve/v1/session", { method: "POST" }));
    expect(created?.status).toBe(200);
  } finally {
    started.close();
    rmSync(project, { recursive: true, force: true });
  }
});

test("HTTP sends prefer a message and legacy questions use the first answer", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: 'call ask_question {"question":"Which color?","options":[{"label":"Red","description":"Warm."},{"label":"Blue","description":"Cool."}]}' });
  expect(await delivery.result()).toMatchObject({ outcome: "awaiting-input" });
  const url = `${urlOf(waiterServer)}/eve/v1/session/${session.id}`;
  const send = (body: unknown) => fetch(url, { method: "POST", body: JSON.stringify(body) });
  const opened = (await session.snapshot()).events.find((event) => event.type === "interaction.opened");
  if (opened?.type !== "interaction.opened") throw new Error("Expected a legacy question.");
  expect((await send({ message: "Red", answers: [{ interactionId: opened.data.interactionId, optionId: "Blue" }] })).status).toBe(200);
  const workflowId = sessionWorkflowId({ agent: "waiter", session: session.id });
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.end");
  expect((await session.snapshot()).events).toContainEqual(expect.objectContaining({
    type: "interaction.settled", data: expect.objectContaining({ response: { optionId: "Red" } }),
  }));
  const next = await session.send('call ask_question {"question":"Which color this time?","options":[{"label":"Red","description":"Warm."},{"label":"Blue","description":"Cool."}]}');
  expect(await next.result()).toMatchObject({ outcome: "awaiting-input" });
  const current = (await session.snapshot()).events.findLast((event) => event.type === "interaction.opened");
  if (current?.type !== "interaction.opened") throw new Error("Expected a second legacy question.");
  const interactionId = current.data.interactionId;
  const offset = await sessionStreamOffset(environment.client, { agent: "waiter", session: session.id });
  expect((await send({ answers: [{ interactionId, optionId: "Blue" }, { interactionId, optionId: "Red" }] })).status).toBe(200);
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.end", offset);
  expect((await session.snapshot()).events).toContainEqual(expect.objectContaining({
    type: "interaction.settled", data: expect.objectContaining({ interactionId, response: { optionId: "Blue" } }),
  }));
});

test("eve's client pauses for approval and sends a denial without creating a fake user message", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: 'call gate {"draft":"the release notes"}' });
  expect(await delivery.result()).toMatchObject({ outcome: "awaiting-input" });
  const before = await session.snapshot();
  expect(typesOf([...before.events])).toContain("turn.paused");
  const facts = before.events.filter((event) => ["call.requested", "call.started", "interaction.opened", "turn.paused"].includes(event.type));
  expect(facts.map(({ type }) => type)).toEqual(["call.requested", "interaction.opened", "turn.paused"]);
  const opened = before.events.find((event) => event.type === "interaction.opened");
  expect(opened).toMatchObject({ data: { request: { kind: "approval", prompt: "Publish the release notes?" } } });
  if (opened?.type !== "interaction.opened") throw new Error("The tool did not request approval.");

  const response = await session.respond([{ interactionId: opened.data.interactionId, optionId: "deny", text: "Keep the draft private." }]);
  expect(await response.result()).toMatchObject({ outcome: "applied" });
  await waitForSessionEvent(environment.client, sessionWorkflowId({ agent: "waiter", session: session.id }), (event) => event.type === "turn.end");
  const after = await session.snapshot();
  expect(typesOf([...after.events])).toContain("turn.settled");
  const lifecycle = after.events.filter((event) => [
    "response.submitted", "response.admitted", "interaction.settled", "response.settled", "call.started", "call.settled",
  ].includes(event.type));
  expect(lifecycle.map(({ type }) => type)).toEqual([
    "response.submitted", "response.admitted", "interaction.settled", "response.settled", "call.settled",
  ]);
  expect(lifecycle[0]).toMatchObject({ data: { deliveryId: response.deliveryId } });
  expect(lifecycle.at(-1)).toMatchObject({
    data: { outcome: "rejected", error: { code: "TOOL_EXECUTION_DENIED", message: expect.stringContaining('"Keep the draft private."') } },
  });
  expect(transcriptOf(after.events).messages.filter(({ role }) => role === "user")).toHaveLength(1);

  const suffix = await fetch(`${urlOf(waiterServer)}/eve/v1/session/${session.id}/stream?follow=false&startIndex=${before.session.streamIndex}`);
  const text = await suffix.text();
  expect(text).toContain('"response.submitted"');
  expect(text).toContain('"interaction.settled"');
  expect(text).not.toContain('"interaction.opened"');
});

test("HTTP batches approve and deny by ID and return one idempotent delivery", async () => {
  const { session, delivery } = await waiter.sessions.create({ message: "parallel " + JSON.stringify([
    ["gate", { draft: "draft 1" }], ["gate", { draft: "draft 2" }],
  ]) });
  expect(await delivery.result()).toMatchObject({ outcome: "awaiting-input" });
  const url = `${urlOf(waiterServer)}/eve/v1/session/${session.id}`;
  const pending = async () => {
    const result = await fetch(`${url}/interactions`);
    expect(result.status).toBe(200);
    return ((await result.json()) as { interactions: { interactionId: string }[] }).interactions;
  };
  const workflowId = sessionWorkflowId({ agent: "waiter", session: session.id });
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.paused" && event.awaiting.length === 2);
  const interactions = await pending();
  expect(interactions).toHaveLength(2);
  const [first, second] = interactions;
  const batch = [
    { interactionId: first!.interactionId, optionId: "approve" },
    { interactionId: second!.interactionId, optionId: "deny" },
  ];
  const post = async (answers: unknown, key = "review-1") => fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ answers }),
    signal: AbortSignal.timeout(5000),
  });
  const malformed = await post([batch[0], batch[0]]);
  expect(malformed.status).toBe(400);
  expect(await pending()).toHaveLength(2);
  expect(await (await post(batch)).json()).toMatchObject({ ok: true, deliveryId: "review-1" });
  expect(await (await post(batch)).json()).toMatchObject({ ok: true, deliveryId: "review-1" });
  expect((await post(batch.slice(0, 1))).status).toBe(409);
  expect((await post(batch.slice(0, 1), "different")).status).toBe(409);
  expect(await pending()).toHaveLength(0);
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.end");
  const events = (await session.snapshot()).events;
  expect(events.filter((event) => event.type === "call.settled")).toHaveLength(2);
  expect(events.filter((event) => event.type === "response.submitted")).toHaveLength(2);
  expect(events.filter((event) => event.type === "delivery.settled" && event.data.deliveryId === "review-1")).toHaveLength(1);
  expect(events.filter((event) => event.type === "call.started")).toHaveLength(1);
});

const localAnswer: ClientToolDeclaration = {
  name: "local_answer", description: "Read the answer from the app.",
  inputSchema: { type: "object", additionalProperties: false },
  outputSchema: { type: "string", minLength: 1 },
};

test("HTTP client tools survive stream reconnect and follow-up declarations expire with the turn", async () => {
  const http = createTeveHttpClient(waiter);
  const before = mock.model.doStreamCalls.length;
  const created = await http.sendMessage(undefined, "call local_answer {}", [localAnswer]);
  const session = waiter.sessions.attach(created.sessionId);
  const interactions = () => http.pendingInteractions(created.sessionId);
  const ref = { agent: "waiter", session: session.id };
  const workflowId = sessionWorkflowId(ref);
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.paused");
  const initial = await interactions();
  expect(initial).toHaveLength(1);
  const { interactionId, claimed } = initial[0]!;
  expect(claimed).toBe(false);
  const snapshot = await session.snapshot();
  expect(snapshot.events.filter(({ type }) => ["call.requested", "call.started", "interaction.opened", "turn.paused"].includes(type))
    .map(({ type }) => type)).toEqual(["call.requested", "call.started", "interaction.opened", "turn.paused"]);
  expect(snapshot.events.find(({ type }) => type === "interaction.opened")).toMatchObject({
    data: { interactionId, request: { kind: "client-tool" } },
  });
  const claim = createToolClaim();
  await http.claimTool(session.id, interactionId, claim);
  const reloaded = createTeveHttpClient(new EveClient({ baseUrl: urlOf(waiterServer) }));
  const [pending] = await reloaded.pendingInteractions(session.id);
  expect(pending).toMatchObject({ interactionId, claimed: true });
  expect(JSON.stringify(pending)).not.toMatch(/"claim"|"digest"/);
  await expect(reloaded.claimTool(session.id, interactionId, createToolClaim())).rejects.toMatchObject({
    status: 409, code: "interaction_conflict",
  });
  await expect(http.submitToolResult(session.id, interactionId, claim, { output: 12 })).rejects.toMatchObject({
    status: 400, code: "invalid_response",
  });
  expect(await interactions()).toHaveLength(1);
  await reloaded.submitToolResult(session.id, interactionId, claim, { output: "the first answer" });
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "call.settled" && event.outcome === "completed" && "output" in event && event.output === "the first answer");
  expect((await session.snapshot()).events).toContainEqual(expect.objectContaining({
    type: "call.settled", data: expect.objectContaining({ output: "the first answer" }),
  }));

  const hold = await session.send('call gate {"draft":"a queued turn"}');
  expect(await hold.result()).toMatchObject({ outcome: "awaiting-input" });
  const { interactionId: gate } = (await interactions())[0]!;
  const offset = await sessionStreamOffset(environment.client, ref);
  const next = await http.sendMessage(session.id, "call second_local {}", [{ ...localAnswer, name: "second_local" }]);
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "turn.paused", offset);
  const followup = await interactions();
  expect(followup.map(({ toolName }) => toolName)).toEqual(["second_local"]);
  const { interactionId: second } = followup[0]!;
  expect(second).not.toBe(gate);
  const secondClaim = createToolClaim();
  await http.claimTool(session.id, second, secondClaim);
  await http.submitToolResult(session.id, second, secondClaim, { output: "the second answer" });
  await waitForSessionEvent(environment.client, workflowId, (event) => event.type === "call.settled" && event.outcome === "completed" && "output" in event && event.output === "the second answer", offset);
  expect((await session.snapshot()).events).toContainEqual(expect.objectContaining({
    type: "call.settled", data: expect.objectContaining({ output: "the second answer" }),
  }));
  const queued = await session.send("say after-client", { turnPolicy: "queue" });
  expect(await queued.result()).toMatchObject({ outcome: "handled", reply: "after-client" });

  const calls = mock.model.doStreamCalls.slice(before);
  const names = (index: number) => calls[index]?.tools?.flatMap((tool) => "name" in tool ? [tool.name] : []);
  expect(names(0)).toContain("local_answer");
  const laterCatalogs = calls.slice(2).map((_, index) => names(index + 2));
  expect(laterCatalogs.flat()).not.toContain("local_answer");
  expect(laterCatalogs.flat()).toContain("second_local");
  const after = await session.snapshot();
  const followupTurn = after.events.find((event) => event.type === "delivery.consumed" && event.data.deliveryId === next.deliveryId);
  expect(followupTurn?.scope?.turnId).toBeDefined();
  expect(after.events.find((event) => event.type === "interaction.settled" && event.data.interactionId === gate))
    .toMatchObject({ data: { outcome: "withdrawn" } });
});

test("queued declarations occupy their own turns between ordinary queued deliveries", async () => {
  const http = createTeveHttpClient(waiter);
  const created = await http.sendMessage(undefined, "call local_answer {}", [localAnswer]);
  const session = waiter.sessions.attach(created.sessionId);
  const { client } = environment;
  const ref = { agent: "waiter", session: session.id };
  const auth = { authenticator: "test", principalType: "user", principalId: "other", attributes: {} };
  const listed = () => http.pendingInteractions(session.id);
  const workflowId = sessionWorkflowId(ref);
  await waitForSessionEvent(client, workflowId, (event) => event.type === "turn.paused");
  const firstInteractions = await listed();
  expect(firstInteractions).toHaveLength(1);
  const [first] = firstInteractions;
  const before = await submitMessage(client, { ...ref, auth, text: "say before", turnPolicy: "queue" });
  const queued = await submitMessage(client, {
    ...ref, auth, text: "call queued_local {}", clientTools: [{ ...localAnswer, name: "queued_local" }],
  });
  const after = await submitMessage(client, { ...ref, auth, text: "say after", turnPolicy: "queue" });
  const firstClaim = createToolClaim();
  await http.claimTool(session.id, first!.interactionId, firstClaim);
  const offset = await sessionStreamOffset(client, ref);
  await http.submitToolResult(session.id, first!.interactionId, firstClaim, { output: "first" });
  await waitForSessionEvent(client, workflowId, (event) => event.type === "turn.paused", offset);
  const theirInteractions = await pendingInteractions(client, ref, auth);
  expect(theirInteractions.map(({ toolName }) => toolName)).toEqual(["queued_local"]);
  const [second] = theirInteractions;
  expect(await listed()).toEqual([]);
  const options = { ...ref, interactionId: second!.interactionId, auth, claim: createToolClaim() };
  await claimTool(client, options);
  await submitToolResult(client, { ...options, output: "second" });
  const scopeOf = (events: readonly SessionStreamEvent[], deliveryId: string) =>
    events.find((event) => event.type === "delivery.consumed" && event.data.deliveryId === deliveryId)?.scope?.turnId;
  await waitForSessionEvent(client, workflowId, (event) => event.type === "message.user" && event.id === after.deliveryId, offset);
  const events = (await session.snapshot()).events;
  expect([before, queued, after].map(({ deliveryId }) => scopeOf(events, deliveryId))).toEqual(["turn_1", "turn_2", "turn_3"]);
});

test.each(["turn-tools", "dynamic-client"])("%s can request approval on HTTP session creation and follow-up messages", async (devAgent) => {
  const dynamicServer = await serveChannels(createChannelHandler({
    registry, client: environment.client, devAgent,
  }), 0, "127.0.0.1");
  try {
    const client = new EveClient({ baseUrl: urlOf(dynamicServer) });
    const { session, delivery } = await client.sessions.create({ message: 'call review_draft {"draft":"first"}' });
    const ref = { agent: devAgent, session: session.id };
    for (const optionId of ["approve", "deny"] as const) {
      const sent = optionId === "approve" ? delivery : await session.send('call review_draft {"draft":"second"}');
      const result = await sent.result();
      expect(result.outcome).toBe("awaiting-input");
      expect(result.interactions).toHaveLength(1);
      const offset = await sessionStreamOffset(environment.client, ref);
      const response = await session.respond([{ interactionId: result.interactions[0]!.interactionId, optionId }]);
      await response.result();
      await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) => event.type === "turn.end", offset);
    }

    const { events } = await session.snapshot();
    expect(events.filter((event) => event.type === "call.started")).toHaveLength(1);
    expect(events.flatMap((event) => event.type === "call.settled" ? [event.data] : [])).toMatchObject([
      { outcome: "completed", output: { published: "first" } },
      { outcome: "rejected" },
    ]);
  } finally {
    dynamicServer.close();
  }
});

test("the HTTP route rejects agent opt-out and a dynamic collision fails before the model", async () => {
  await expect(createTeveHttpClient(eve).sendMessage(undefined, "hello", [localAnswer])).rejects.toMatchObject({ status: 403 });
  const invalid = await fetch(`${urlOf(waiterServer)}/eve/v1/session`, {
    method: "POST", body: JSON.stringify({ message: "hello", clientTools: [{ ...localAnswer, name: "eve__reply" }] }),
  });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: expect.stringContaining("avoid reserved names") });
  const dynamicServer = await serveChannels(createChannelHandler({
    registry, client: environment.client, devAgent: "dynamic-client",
  }), 0, "127.0.0.1");
  try {
    const baseUrl = urlOf(dynamicServer);
    const eveClient = new EveClient({ baseUrl });
    const before = mock.vip.doStreamCalls.length;
    const delivery = await createTeveHttpClient(eveClient).sendMessage(undefined, "call local_answer {}", [localAnswer]);
    const session = eveClient.sessions.attach(delivery.sessionId);
    await waitForSessionEvent(environment.client, sessionWorkflowId({ agent: "dynamic-client", session: session.id }), (event) => event.type === "turn.error");
    expect((await session.snapshot()).events).toContainEqual(expect.objectContaining({
      type: "turn.settled", data: expect.objectContaining({ outcome: "failed",
        error: expect.objectContaining({ message: expect.stringContaining('Client tool "local_answer" collides') }) }),
    }));
    expect(mock.vip.doStreamCalls.length).toBe(before);
  } finally {
    dynamicServer.close();
  }
});

test("unhandled HTTP 500 errors return an opaque message without leaking internal details", async () => {
  const secretDetail = "internal-db-secret-token-xyz";
  const brokenClient = {
    workflow: {
      startUpdateWithStart: async () => {
        throw new Error(secretDetail);
      },
    },
  } as unknown as typeof environment.client;
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  const brokenServer = await serveChannels(
    createChannelHandler({ registry, client: brokenClient, devAgent: "waiter" }),
    0,
    "127.0.0.1",
  );
  try {
    const response = await fetch(`${urlOf(brokenServer)}/eve/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "hello" }),
    });
    expect(response.status).toBe(500);
    const payload = await response.json();
    expect(payload).toEqual({ ok: false, error: "Internal server error." });
    expect(JSON.stringify(payload)).not.toContain(secretDetail);
  } finally {
    brokenServer.close();
    spy.mockRestore();
  }
});

test("openStreamBody close does not cancel a stream whose reader holds the lock", async () => {
  const body = new ReadableStream<Uint8Array>();
  const cancel = vi.spyOn(body, "cancel");
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(body, { headers: { [EVE_STREAM_VERSION_HEADER]: EVE_MESSAGE_STREAM_VERSION } }));
  try {
    const opened = await openStreamBody({
      baseUrl: "https://eve.test",
      path: "/eve/v1/session/s/stream",
      resolveHeaders: async () => new Headers(),
      startIndex: 0,
    });
    const reader = opened.response.body!.getReader();
    opened.close();
    expect(cancel).not.toHaveBeenCalled();
    await reader.cancel();
    reader.releaseLock();
  } finally {
    fetchSpy.mockRestore();
  }
});

test("session emitData appends and reconciles idle data without a model turn", async () => {
  const { client } = environment;
  const before = mock.model.doStreamCalls.length;
  const { session } = await eve.sessions.create();
  const ref = { agent: "weather", session: session.id };
  const host = { agent: ref.agent, channel: "eve", client, taskQueue: DEFAULT_TASK_QUEUE };
  const server = sessionOperations(host).attachSession(session.id);
  await server.emitData("job", { step: 1 }, { id: "job-1" });
  const first = await session.snapshot();
  expect(first.events.map(({ type }) => type)).toEqual(["session.started", "data.emitted"]);
  await emitData(client, { ...ref, kind: "job", value: { step: 2 }, id: "job-1" });
  await server.emitData("note", "one");
  await server.emitData("note", "two");
  const suffix: SessionStreamEvent[] = [];
  for await (const event of session.stream({ follow: false, startIndex: first.session.streamIndex })) suffix.push(event);
  expect(suffix.map(({ type, scope, data }) => [type, scope, data])).toEqual([
    ["data.emitted", undefined, { kind: "job", value: { step: 2 }, id: "job-1" }],
    ["data.emitted", undefined, { kind: "note", value: "one" }],
    ["data.emitted", undefined, { kind: "note", value: "two" }],
  ]);
  const view = foldEvents(emptySessionView(), [...first.events, ...suffix]);
  expect(dataRows(view).map(({ kind, id, value }) => [kind, id, value])).toEqual([
    ["job", "job-1", { step: 2 }], ["note", undefined, "one"], ["note", undefined, "two"],
  ]);
  expect(await getMessages(client, ref)).toEqual([]);
  expect(mock.model.doStreamCalls).toHaveLength(before);
  await server.end();
  await expect(server.emitData("late", true)).rejects.toBeInstanceOf(SessionNotActiveError);
  expect(await server.active()).toBe(false);
});

test("session emitData rejects invalid data, foreign channels and stale workflow lineages", async () => {
  const { client } = environment;
  const { session } = await eve.sessions.create();
  const ref = { agent: "weather", session: session.id };
  const host = { agent: ref.agent, channel: "eve", client, taskQueue: DEFAULT_TASK_QUEUE };
  const server = sessionOperations(host).attachSession(session.id);
  const foreign = sessionOperations({ ...host, channel: "other" }).attachSession(session.id);
  await expect(foreign.emitData("job", true)).rejects.toBeInstanceOf(SessionNotActiveError);
  await expect(server.emitData("  ", true)).rejects.toThrow(/kind/);
  await expect(server.emitData("job", true, { id: "" })).rejects.toThrow(/id/);
  await expect(server.emitData("job", NaN)).rejects.toThrow(/JSON/);
  await expect(server.emitData("job", "🌊".repeat(4096))).rejects.toThrow(/16 KiB/);
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  const firstExecutionRunId = (await handle.describe()).raw.workflowExecutionInfo!.firstRunId!;
  const data = { kind: "job", value: true };
  await expect(handle.executeUpdate(EMIT_DATA_UPDATE, { args: [{ data, firstExecutionRunId: "stale" }] })).rejects.toThrow();
  await expect(handle.executeUpdate(EMIT_DATA_UPDATE, {
    args: [{ data: { ...data, scope: { turnId: "turn_0" } }, firstExecutionRunId }],
  })).rejects.toThrow();
  expect(await sessionStreamOffset(client, ref)).toBe(0);
  await server.end();
});

test("session emitData bounds pending data and checks the verified owner after a turn", async () => {
  const { client } = environment;
  const { session } = await eve.sessions.create();
  const ref = { agent: "weather", session: session.id };
  const server = sessionOperations({ agent: ref.agent, channel: "eve", client, taskQueue: DEFAULT_TASK_QUEUE }).attachSession(session.id);
  const chunk = "x".repeat(15 * 1024);
  for (let index = 0; index < 8; index++) await server.emitData("chunk", chunk, { id: "latest" });
  await expect(server.emitData("chunk", chunk)).rejects.toThrow(/128 KiB/);
  const auth = { authenticator: "test", principalType: "user", principalId: "owner", attributes: { tenant: "one" } };
  for await (const event of sendMessage(client, { ...ref, auth, text: "say hello" })) {
    expect(event.type).not.toBe("turn.error");
  }
  expect(JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt)).not.toContain(chunk);
  const before = mock.model.doStreamCalls.length;
  await expect(server.emitData("chunk", chunk, { auth: { ...auth, attributes: { tenant: "two" } } })).rejects.toThrow(/owner/);
  await server.emitData("chunk", chunk, { auth });
  const { events } = await session.snapshot();
  expect(events.at(-1)).toMatchObject({ type: "data.emitted", data: { kind: "chunk", value: chunk } });
  expect(events.at(-1)?.scope).toBeUndefined();
  expect(events.filter(({ type }) => type === "turn.started")).toHaveLength(1);
  expect(mock.model.doStreamCalls).toHaveLength(before);
  await server.end();
}, 60_000);

test("HTTP session stream delivers turn.settled ctx.emitData live and on resume", async () => {
  const emitterServer = await serveChannels(
    createChannelHandler({ registry, client: environment.client, devAgent: "emitter" }),
    0,
    "127.0.0.1",
  );
  const seenLive: unknown[] = [];
  const store = new SessionStore({
    baseUrl: urlOf(emitterServer),
    followWhile: (view) =>
      Boolean(activeTurn(view)) || latestData(view, "follow_ups", { turnId: "turn_0" }) === undefined,
  });
  store.setCallbacks({
    onData: (item) => seenLive.push(item),
  });
  try {
    await store.send({ message: "say hi" });
    const deadline = Date.now() + 20_000;
    while (seenLive.length === 0) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for live data.emitted.");
      await setTimeout(25);
    }
    expect(seenLive).toEqual([
      expect.objectContaining({
        kind: "follow_ups",
        id: "chips",
        value: { items: ["Ask about turn_0"] },
        scope: { turnId: "turn_0" },
      }),
    ]);
    const assistant = store.snapshot.messages.find((message) => message.role === "assistant")!;
    expect(assistant.parts.filter((part) => part.type === "data")).toEqual([
      expect.objectContaining({
        type: "data",
        kind: "follow_ups",
        id: "chips",
        value: { items: ["Ask about turn_0"] },
      }),
    ]);

    const sessionId = store.snapshot.session!.sessionId;
    const settledIndex = store.snapshot.events.find((event) => event.type === "turn.settled")!.meta.position.line;
    const emitterClient = new EveClient({ baseUrl: urlOf(emitterServer) });
    const replayed: SessionStreamEvent[] = [];
    for await (const event of emitterClient.sessions.attach(sessionId).stream({ follow: false, startIndex: settledIndex + 1 })) {
      replayed.push(event);
    }
    expect(replayed).toContainEqual(
      expect.objectContaining({
        type: "data.emitted",
        scope: { turnId: "turn_0" },
        data: { kind: "follow_ups", id: "chips", value: { items: ["Ask about turn_0"] } },
      }),
    );
  } finally {
    detachSessionStore(store);
    emitterServer.close();
  }
}, 60_000);
