import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createChannelHandler, type ChannelHandler } from "../src/channels/host.js";
import { cancelTurn, followTask, readTask, sendMessage, sessionWorkflowId, type SessionOutput, type SessionRef } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { taskOwner } from "../src/execution/tasks/table.js";
import { CHILD_INTERACTION, TASK_BINDING_QUERY, type ChildBinding, type ChildInteractionNotice } from "../src/execution/tasks/types.js";
import { Client as EveClient } from "../src/vendor/eve/client/index.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const baseUrl = "http://task-stream.test";
const auth = { authenticator: "test", principalId: "reader", principalType: "user", attributes: { tenant: "one" } };
const authHeaders = { "x-tenant": "one" };
const template = createMockProvider().model;
const authorizeRelay = Symbol.for("teve.test.authorize-relay");
const model = new MockLanguageModelV4({
  async doStream(options) {
    const prompt = options.prompt.filter((message) =>
      message.role !== "user" || !message.content.some((part) => part.type === "text" && part.text.startsWith("[Tasks]")));
    const last = prompt.at(-1);
    if (last?.role === "user" && last.content.some((part) => part.type === "text" && part.text === "large reply")) {
      prompt[prompt.length - 1] = { role: "user", content: [{ type: "text", text: `say ${"x".repeat(50_000)}` }] };
    }
    return await template.doStream({ ...options, prompt });
  },
});
let root: string;
let env: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;
let handle: ChannelHandler;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("reply-to");
  const main = path.join(root, "agents", "main");
  writeFileSync(path.join(main, "tools", "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
  writeFileSync(path.join(main, "tools", "ask_question.ts"), 'export { default } from "@nautilusengineering/teve/tools/ask_question";');
  writeFileSync(path.join(main, "tools", "read_task.ts"), 'export { default } from "@nautilusengineering/teve/tools/read_task";');
  writeFileSync(path.join(main, "tools", "gate.ts"), `
    export default {
      description: "Run an approved action",
      inputSchema: { type: "object" },
      approval: {
        request: () => true,
        async response() {
          await globalThis[Symbol.for("teve.test.authorize-relay")];
          return { status: "allowed" };
        },
      },
      execute: () => "approved",
    };
  `);
  mkdirSync(path.join(main, "channels"), { recursive: true });
  writeFileSync(path.join(main, "channels", "eve.ts"), `
    import { eveChannel } from "@nautilusengineering/teve/channels/eve";
    export default eveChannel({
      auth: (req) => req.headers.get("x-tenant") === null ? null : ({
        authenticator: "test", principalId: "reader", principalType: "user",
        attributes: { tenant: req.headers.get("x-tenant") },
      }),
    });
  `);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  worker = await createTeveWorker({
    root, registry, connection: env.nativeConnection, provider: new MockProviderV4({ languageModels: { mock: model } }),
  });
  running = worker.run();
  handle = createChannelHandler({ registry, client: env.client, devAgent: "main" });
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (resource: Parameters<typeof realFetch>[0], init?: RequestInit) => {
    const request = new Request(resource, init);
    if (new URL(request.url).origin !== baseUrl) return realFetch(request);
    return (await handle(request)) ?? new Response(null, { status: 404 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  worker?.shutdown();
  await running;
  await env?.teardown();
  rmSync(root, { recursive: true, force: true });
});

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const send = (ref: SessionRef, text: string, caller = auth): Promise<SessionOutput[]> =>
  collect(sendMessage(env.client, { ...ref, text, auth: caller }));

test("Eve follows a recorded child and rejects different coordinates or callers", async () => {
  const eve = new EveClient({ baseUrl, headers: authHeaders });
  const { session, delivery } = await eve.sessions.create({ message: 'call agent {"message":"say child answer"}' });
  const events = await collect(delivery.stream({ signal: AbortSignal.timeout(8_000) }));
  const started = events.find((event) => event.type === "task.started")!;
  const opened = events.find((event) => event.type === "child.opened")!;
  expect(opened.data.owner).toEqual(started.data.startedBy);
  expect(events.filter(({ type }) => type === "child.opened")).toHaveLength(1);
  expect(events.filter(({ type }) => type === "call.started")).toHaveLength(1);
  expect(events.filter(({ type }) => type === "call.settled")).toMatchObject([{ data: { output: "child answer" } }]);

  const child = session.agent(opened);
  expect(child.taskId).toBe(started.data.taskId);
  const trace = await collect(child.stream({ follow: false, reconnect: false, signal: AbortSignal.timeout(8_000) }));
  expect(trace).toContainEqual(expect.objectContaining({ type: "content.completed", data: expect.objectContaining({ value: "child answer" }) }));
  const resumed = await collect(child.stream({ startIndex: 1, follow: false, reconnect: false, signal: AbortSignal.timeout(8_000) }));
  expect(resumed.some(({ type }) => type === "session.started")).toBe(false);
  expect(resumed.some(({ type }) => type === "turn.settled")).toBe(true);

  const target = `${opened.data.stream}?follow=false`;
  const direct = await fetch(baseUrl + target, { headers: authHeaders });
  expect(direct.status).toBe(200);
  expect(await direct.text()).toContain("child answer");
  const pathParts = target.split("/");
  for (const index of [4, 6, 7]) {
    const forged = [...pathParts];
    forged[index] = index === 4 ? `eve-${crypto.randomUUID()}` : crypto.randomUUID();
    expect((await fetch(baseUrl + forged.join("/"), { headers: authHeaders })).status).toBe(409);
  }
  expect((await fetch(baseUrl + target, { headers: { "x-tenant": "two" } })).status).toBe(409);
  expect((await fetch(baseUrl + target)).status).toBe(401);
  const descendant = new URL(`/eve/v1/session/${session.id}/descendants/stream`, baseUrl);
  descendant.searchParams.set("children", JSON.stringify([{ sessionId: opened.data.sessionId, position: 1 }]));
  expect((await fetch(descendant, { headers: authHeaders })).status).toBe(409);

  const ref = { agent: "main", session: session.id };
  const denied = await send(ref, `call read_task ${JSON.stringify({ taskId: started.data.taskId })}`,
    { ...auth, attributes: { tenant: "two" } });
  expect(denied).toContainEqual(expect.objectContaining({ type: "tool.error", tool: "read_task",
    message: expect.stringContaining("unavailable to the caller") }));
}, 20_000);

test("the trusted reader and opt-in tool return bounded snapshots without a child Update", async () => {
  const ref = { agent: "main", session: "snapshot" };
  const output = await send(ref, 'call agent {"message":"large reply"}');
  const started = output.find((event) => event.type === "task.started")!;
  const child = output.find((event) => event.type === "child.opened")!;
  expect(output).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "agent", output: expect.stringMatching(/^Started task /) }));

  const parent = env.client.workflow.getHandle(sessionWorkflowId(ref));
  const recorded = await parent.query<{ binding: ChildBinding }, [{ taskId: string; owner: string }]>(TASK_BINDING_QUERY, {
    taskId: started.taskId, owner: taskOwner(auth),
  });
  const bound = env.client.workflow.getHandle(recorded.binding.workflowId);
  const updates = async () => (await bound.fetchHistory()).events?.filter((event) => event.workflowExecutionUpdateAcceptedEventAttributes).length;
  const before = await updates();
  const snapshot = await readTask(env.client, { ...ref, taskId: started.taskId, auth });
  expect(snapshot).toMatchObject({ status: "idle", truncated: true });
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(32 * 1024);
  expect(snapshot.events.map(([, event]) => event.type)).toEqual(["turn.end"]);
  expect(snapshot.next).toBeDefined();
  const tail = await readTask(env.client, { ...ref, taskId: started.taskId, auth, cursor: snapshot.next });
  expect(tail.next).toBeUndefined();
  const reply = [...snapshot.events, ...tail.events]
    .flatMap(([, event]) => event.type === "turn.end" ? [event.text] : []).join("");
  expect(reply).toBe("x".repeat(50_000));

  const viaTool = await send(ref, `call read_task ${JSON.stringify({ taskId: started.taskId })}`);
  expect(viaTool).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "read_task", output: snapshot }));
  const viaToolTail = await send(ref, `call read_task ${JSON.stringify({ taskId: started.taskId, cursor: snapshot.next })}`);
  expect(viaToolTail).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "read_task", output: tail }));
  expect(await updates()).toEqual(before);

  const stream = followTask(env.client, { ...ref, child, auth });
  const first = await stream.next();
  await stream.return(undefined);
  expect(first.value).toMatchObject({ offset: 0, event: { type: "message.user" } });
  const from = first.done ? 1 : first.value.offset + 1;
  const seen: string[] = [];
  for await (const item of followTask(env.client, { ...ref, child, auth, offset: from })) {
    expect(item.offset).toBeGreaterThanOrEqual(from);
    seen.push(item.event.type);
    if (item.event.type === "turn.end") break;
  }
  expect(seen).toEqual(["text.delta", "turn.end"]);
}, 20_000);

test("the Eve HTTP session forwards a free-text child answer and refuses a different tenant", async () => {
  const eve = new EveClient({ baseUrl, headers: authHeaders });
  const message = 'call ask_question {"question":"Which report?"}';
  const { session, delivery } = await eve.sessions.create({ message: `call agent ${JSON.stringify({ message })}` });
  const events = await collect(delivery.stream({ signal: AbortSignal.timeout(8_000) }));
  const opened = events.find((event) => event.type === "child.opened")!;
  const question = events.find((event) => event.type === "interaction.opened")!;
  expect(question.data).toMatchObject({
    request: { kind: "question", prompt: "Which report?", title: "agent" },
    origin: { sessionId: opened.data.sessionId, call: { name: "ask_question" } },
  });
  expect(question.data.interactionId).not.toBe(question.data.origin?.interactionId);
  const answers = [{ interactionId: question.data.interactionId, text: "Weekly report" }];
  const route = `${baseUrl}/eve/v1/session/${session.id}`;
  const refused = await fetch(route, {
    method: "POST", headers: { "x-tenant": "two", "content-type": "application/json" },
    body: JSON.stringify({ answers }),
  });
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("Only the delegated task's requester can respond.");
  const resumed = await session.respond(answers);
  const completed = await collect(resumed.stream({ signal: AbortSignal.timeout(8_000) }));
  expect(completed).toContainEqual(expect.objectContaining({
    type: "interaction.settled", data: expect.objectContaining({ interactionId: question.data.interactionId, outcome: "accepted" }),
  }));
  expect(JSON.stringify(completed)).toContain("Weekly report");
});

test("a forwarded answer stays pending until the child settles its interaction", async () => {
  const eve = new EveClient({ baseUrl, headers: authHeaders });
  const { session, delivery } = await eve.sessions.create({ message: 'call agent {"message":"call gate {}"}' });
  const events = await collect(delivery.stream({ signal: AbortSignal.timeout(15_000) }));
  const task = events.find((event) => event.type === "task.started")!;
  const gate = events.find((event) => event.type === "interaction.opened")!;
  expect(gate.data.request.kind).toBe("approval");
  const ref = { agent: "main", session: session.id };
  const workflowId = sessionWorkflowId(ref);
  const parent = env.client.workflow.getHandle(workflowId);
  const { binding } = await parent.query<{ binding: ChildBinding }, [{ taskId: string; owner: string }]>(
    TASK_BINDING_QUERY, { taskId: task.data.taskId, owner: taskOwner(auth) },
  );
  const authorization = Promise.withResolvers<void>();
  const globals = globalThis as typeof globalThis & { [authorizeRelay]?: Promise<void> };
  globals[authorizeRelay] = authorization.promise;
  const answer = session.respond([{ interactionId: gate.data.interactionId, optionId: "approve" }]);
  void answer.catch(() => undefined);
  try {
    let responseId = "";
    await waitForSessionEvent(env.client, workflowId, (event) => {
      if (event.type !== "response.submitted" || event.interactionId !== gate.data.interactionId) return false;
      responseId = event.responseId;
      return true;
    });
    // Deliver the acknowledgement in its own workflow task. Authorization keeps the real
    // settlement behind the gate, so this exercises the two possible signal arrivals independently.
    await parent.signal(CHILD_INTERACTION, {
      kind: "acknowledged", accepted: true, responseId, id: gate.data.origin!.interactionId,
      admission: { binding, sequence: 1, callId: task.data.startedBy.callId },
    } satisfies ChildInteractionNotice);
    expect(await cancelTurn(env.client, { ...ref, turnId: "another-turn" })).toEqual({ status: "no_active_turn" });
    const before = await session.snapshot();
    expect(before.events.some((event) => event.type === "response.settled" && event.data.responseId === responseId)).toBe(false);
    authorization.resolve();
    const responseDelivery = await answer;
    const result = await collect(responseDelivery.stream({ signal: AbortSignal.timeout(15_000) }));
    expect(result.filter((event) =>
      (event.type === "interaction.settled" && event.data.interactionId === gate.data.interactionId) ||
      (event.type === "response.settled" && event.data.responseId === responseId) ||
      (event.type === "delivery.settled" && event.data.deliveryId === responseDelivery.deliveryId)))
      .toMatchObject([
        { type: "interaction.settled", data: { interactionId: gate.data.interactionId, outcome: "accepted" } },
        { type: "response.settled", data: { responseId, outcome: "applied" } },
        { type: "delivery.settled", data: { outcome: "applied" } },
      ]);
  } finally {
    authorization.resolve();
    await answer.catch(() => undefined);
    delete globals[authorizeRelay];
  }
});
