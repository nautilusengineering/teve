import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultPayloadConverter, type Workflow } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { gzipSync } from "node:zlib";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { eveChannel } from "../src/channels/eve.js";
import { sessionOperations, withSessionHost } from "../src/channels/session.js";
import { attachRouteSessionCreator, type RouteHandlerArgs } from "../src/channels/shims/channel.js";
import { compactSession, getMessages, getTurnState, pendingInteractions, respond, sendMessage, sessionWorkflowId, submitMessage } from "../src/client.js";
import { DEFAULT_TASK_QUEUE, EVENTS_QUERY, type EventsPage, type SessionInput } from "../src/types.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const auth = { authenticator: "test", principalType: "user", principalId: "requester", attributes: {} };
const mock = createMockProvider();
const meteredModel = new MockLanguageModelV4({
  doStream: async () => ({
    stream: convertArrayToReadableStream([
      { type: "text-start", id: "text" },
      { type: "text-delta", id: "text", delta: "Metered reply" },
      { type: "text-end", id: "text" },
      {
        type: "finish", finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 40_000_001, cacheRead: 2, cacheWrite: 3, noCache: 39_999_996 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        providerMetadata: { gateway: { cost: "0.25", marketCost: "0.5" } },
      },
    ]),
  }),
});
const selectedModel = new MockLanguageModelV4({
  async doStream(options) {
    const streamed = await mock.model.doStream(options);
    return { ...streamed, stream: streamed.stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        controller.enqueue(part.type === "finish" ? {
          ...part, usage: { ...part.usage, outputTokens: { ...part.usage.outputTokens, total: 3 } },
        } : part);
      },
    })) };
  },
});
let root: string;
let environment: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;

function agent(name: string, definition: string) {
  const dir = path.join(root, "agents", name);
  mkdirSync(dir, { recursive: true });
  const model = definition.startsWith("model:") ? "" : 'model: "mock", ';
  writeFileSync(path.join(dir, "agent.ts"), `export default { ${model}${definition} };`);
  writeFileSync(path.join(dir, "instructions.md"), "Help the user.");
}

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", "test-session-budget-signing-key-01");
  root = copyFixture();
  agent("budget", "limits: { sessionUsage: ({ window }) => window.outputTokens >= 1 }");
  agent("fail-budget", "limits: { sessionUsage: { limit: ({ total }) => total.outputTokens >= 1, onExceed: 'fail' } }");
  agent("default-budget", 'model: "metered", compaction: false');
  agent("uncapped", 'model: "metered", compaction: false, limits: { sessionUsage: false }');
  agent("cost-budget", 'model: "metered", compaction: false, limits: { sessionUsage: ({ window }) => window.costUsd >= 0.25 && window.marketCostUsd >= 0.5 }');
  agent("manual-budget", "limits: { sessionUsage: ({ window }) => window.outputTokens >= 2 }, eventHistoryBytes: 128_000");
  agent("compaction-budget", "limits: { sessionUsage: ({ window }) => window.outputTokens >= 4 }, compaction: { contextWindow: 4_000, threshold: 0.5 }");
  for (const [name, rootLimit, childLimit] of [
    ["parent-budget", "({ total }) => total.outputTokens >= 2", undefined],
    ["child-budget", "false", "({ window }) => window.outputTokens >= 1"],
  ] as const) {
    agent(name, `limits: { sessionUsage: ${rootLimit} }`);
    agent(`${name}/subagents/reviewer`, `description: "Review work", ${childLimit === undefined ? "" : `limits: { sessionUsage: ${childLimit} }`}`);
    const tools = path.join(root, "agents", name, "tools");
    const childTools = path.join(root, "agents", name, "subagents", "reviewer", "tools");
    mkdirSync(tools);
    mkdirSync(childTools);
    writeFileSync(path.join(tools, "foreground.ts"), 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
    writeFileSync(path.join(childTools, "ping.ts"), 'export default { description: "Ping", inputSchema: { type: "object" }, execute: () => "pong" };');
  }
  agent("selected-budget", "limits: { sessionUsage: ({ window }) => window.outputTokens >= 3 }");
  const selectedTools = path.join(root, "agents", "selected-budget", "tools");
  mkdirSync(selectedTools);
  writeFileSync(path.join(selectedTools, "agent.ts"), `
    import { agent } from "@nautilusengineering/teve/tools/agent";
    export default agent({ models: { selected: { model: "selected-usage", description: "Metered child" } } });
  `);
  writeFileSync(path.join(selectedTools, "foreground.ts"), 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow({ mode: "execute" });');
  writeFileSync(path.join(selectedTools, "ping.ts"), 'export default { description: "Ping", inputSchema: { type: "object" }, execute: () => "pong" };');
  agent("invalid-budget", "limits: { sessionUsage: { limit: () => true, onExceed: 'stop' } }");
  const registry = new AgentRegistry(root);
  await registry.load();
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", `limit.historyCount.suggestContinueAsNew=${process.env.TEVE_RECORD_BUDGET_HISTORY ? 1000 : 80}`],
    },
  });
  worker = await createTeveWorker({
    root, registry, connection: environment.nativeConnection, provider: mock.provider,
    models: (id) => id === "metered" ? meteredModel : id === "selected-usage" ? selectedModel : undefined,
  });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const turn = async (ref: { agent: string; session: string }, text: string, approvals = true) => {
  const events = [];
  for await (const event of sendMessage(environment.client, { ...ref, auth, approvals, text })) events.push(event);
  return events.at(-1);
};

test("validates the authored policy", async () => {
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([
    expect.stringContaining("limits.sessionUsage"),
  ]);
});

test("parks, queues a message, and resumes the same turn on approval", async () => {
  const ref = { agent: "budget", session: "approve" };
  const id = sessionWorkflowId(ref);
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  expect(prompt?.request).toMatchObject({ kind: "budget", allowFreeform: false });
  const other = { ...auth, principalId: "other" };
  expect(await pendingInteractions(environment.client, ref, other)).toEqual([]);
  await expect(respond(environment.client, {
    ...ref, auth: other, answers: [{ interactionId: prompt!.interactionId, optionId: "approve" }],
  })).rejects.toMatchObject({ cause: { type: "InteractionForbidden" } });
  const queued = await submitMessage(environment.client, { ...ref, auth, approvals: true, text: "new context" });
  expect(await pendingInteractions(environment.client, ref, auth)).toEqual([prompt]);
  await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId: "approve" }] });
  await waitForSessionEvent(environment.client, id, (event) => event.type === "message.user" && event.id === queued.deliveryId);
  await waitForSessionEvent(environment.client, id, (event) => event.type === "turn.end" && event.text.includes("new context"));
  if (process.env.TEVE_RECORD_BUDGET_HISTORY) {
    const history = await environment.client.workflow.getHandle(id).fetchHistory();
    writeFileSync(new URL("./fixtures/histories/session-with-usage-budget.json.gz", import.meta.url), gzipSync(historyToJSON(history)));
  }
});

test("declining cancels the turn and still asks on the next message", async () => {
  const ref = { agent: "budget", session: "decline" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId: "deny" }] });
  await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) => event.type === "turn.cancelled");
  expect(await turn(ref, "third")).toMatchObject({ type: "turn.paused" });
});

test.each([["fail-budget", true], ["budget", false]] as const)(
  "terminates an exhausted session for %s with interactive transport %s",
  async (agent, approvals) => {
    const ref = { agent, session: "terminate" };
    expect(await turn(ref, "first", approvals)).toMatchObject({ type: "turn.end" });
    expect(await turn(ref, "second", approvals)).toMatchObject({
      type: "turn.error", error: { code: "SESSION_USAGE_LIMIT_REACHED", details: { total: { outputTokens: 1 }, window: { outputTokens: 1 } } },
    });
    const handle = environment.client.workflow.getHandle<Workflow>(sessionWorkflowId(ref));
    await expect(handle.result()).rejects.toMatchObject({ cause: { type: "SESSION_USAGE_LIMIT_REACHED" } });
  },
);


test("the default is 40 million uncached input tokens and false disables checks", async () => {
  const limited = { agent: "default-budget", session: "default" };
  expect(await turn(limited, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(limited, "second")).toMatchObject({ type: "turn.end" });
  expect(await turn(limited, "third")).toMatchObject({ type: "turn.paused" });
  const ref = { agent: "uncapped", session: "no-limit" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.end" });
  const history = await environment.client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  expect(history.events?.map((event) => event.activityTaskScheduledEventAttributes?.activityType?.name))
    .not.toContain("evaluateSessionUsage");
});

test("includes streamed provider charges and market costs in the callback", async () => {
  const ref = { agent: "cost-budget", session: "cost" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.paused" });
});

test("carries totals and the approved baseline through Continue-As-New", async () => {
  const ref = { agent: "budget", session: "rollover" };
  const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref));
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  const initial = (await handle.describe()).runId;
  let index = 0;
  for (; index < 8; index++) {
    const text = `message ${index}`;
    expect(await turn(ref, text)).toMatchObject({ type: "turn.paused" });
    const [prompt] = await pendingInteractions(environment.client, ref, auth);
    expect(prompt?.interactionId.endsWith(`:limit:usage:${index}`)).toBe(true);
    await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId: "approve" }] });
    await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) => event.type === "turn.end" && event.text.endsWith(text));
    try {
      await expect.poll(async () => (await handle.describe()).runId, { timeout: 400 }).not.toBe(initial);
      break;
    } catch {
      if (index === 7) throw new Error("The session did not Continue-As-New.");
    }
  }
  const start = (await handle.fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
  const state = defaultPayloadConverter.fromPayload<SessionInput>(start!.input!.payloads![0]!).carried;
  expect(state?.budget).toMatchObject({ total: { outputTokens: index + 2 }, approvedAt: { outputTokens: index + 1 }, windowIndex: index + 1 });
  expect(await turn(ref, "after rollover")).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  expect(prompt?.interactionId.endsWith(`:limit:usage:${index + 1}`)).toBe(true);
});

const delegate = (message: string) => "call foreground " + JSON.stringify({
  js: `return await ctx.agent("reviewer", { message: ${JSON.stringify(message)} });`,
});

test("delegated usage reaches the parent's limit before the next model call", async () => {
  const ref = { agent: "parent-budget", session: "child-spend" };
  expect(await turn(ref, delegate("say child-used-one-token"))).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  expect(prompt).toMatchObject({ request: { kind: "budget" } });
  expect(prompt?.origin).toBeUndefined();
  await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId: "approve" }] });
  await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) => event.type === "turn.end");
});

test.each(["approve", "deny"] as const)("relays the child's own budget and handles %s", async (optionId) => {
  const ref = { agent: "child-budget", session: optionId };
  const id = sessionWorkflowId(ref);
  expect(await turn(ref, delegate("call ping {}"))).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  expect(prompt).toMatchObject({ request: { kind: "budget" }, origin: { sessionId: expect.any(String) } });
  await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId }] });
  await waitForSessionEvent(environment.client, id, (event) =>
    event.type === (optionId === "approve" ? "turn.end" : "turn.cancelled"));
});

test("a delegated child without input proxying stops before another call", async () => {
  const ref = { agent: "child-budget", session: "headless-child" };
  const result = await turn(ref, delegate("call ping {}"), false);
  expect(result).toMatchObject({ type: "turn.end", text: expect.stringContaining("The session reached its usage limit.") });
  expect(await pendingInteractions(environment.client, ref, auth)).toHaveLength(0);
});

test("a compaction summary that reaches the limit pauses before the next model call", async () => {
  const ref = { agent: "compaction-budget", session: "summary-cost" };
  for (const label of ["one", "two", "three"]) {
    expect(await turn(ref, label + " word".repeat(240))).toMatchObject({ type: "turn.end" });
  }
  const summaries = mock.model.doGenerateCalls.length;
  expect(await turn(ref, "fourth")).toMatchObject({ type: "turn.paused" });
  expect(mock.model.doGenerateCalls.length).toBe(summaries + 1);
  const page = await environment.client.workflow.getHandle(sessionWorkflowId(ref)).query<EventsPage, [number]>(EVENTS_QUERY, 0);
  expect(page.events.some(([, event]) => event.type === "context.settled" && event.outcome === "completed")).toBe(true);
});


const http = eveChannel({ auth: () => auth });
const httpRoute = (agent: string, method: "GET" | "POST", suffix: string, sessionId?: string, body?: unknown, search = "") => {
  const base = "/eve/v1/session";
  const pattern = base + (sessionId === undefined ? "" : "/:sessionId") + suffix;
  const path = base + (sessionId === undefined ? "" : "/" + sessionId) + suffix;
  const handler = http.routes.find((route) => route.path === pattern && route.method === method)!.handler;
  const host = { client: environment.client, taskQueue: DEFAULT_TASK_QUEUE, channel: "eve", agent };
  const operations = sessionOperations(host);
  const args = attachRouteSessionCreator({
    attachSession: operations.attachSession, params: { sessionId },
  } as unknown as RouteHandlerArgs, operations.createSession);
  return withSessionHost(host, () => handler(
    new Request("http://localhost" + path + search, { method, ...(body !== undefined && { body: JSON.stringify(body) }) }), args,
  ));
};

test("an identified Eve HTTP session can approve, and the stream shows a single terminal budget failure", async () => {
  for (const agent of ["budget", "fail-budget"]) {
    const created = await httpRoute(agent, "POST", "", undefined, { message: "first HTTP message" });
    expect(created.status).toBe(200);
    const { sessionId } = await created.json() as { sessionId: string };
    const id = sessionWorkflowId({ agent, session: sessionId });
    await waitForSessionEvent(environment.client, id, (event) => event.type === "turn.end");
    const sent = await httpRoute(agent, "POST", "", sessionId, { message: "second HTTP message" });
    expect(sent.status).toBe(200);
    if (agent === "budget") {
      await waitForSessionEvent(environment.client, id, (event) =>
        event.type === "turn.paused" || (event.type === "turn.end" && event.text.includes("second HTTP message")));
      const response = await httpRoute(agent, "GET", "/interactions", sessionId);
      const { interactions } = await response.json() as { interactions: { interactionId: string }[] };
      expect(interactions).toHaveLength(1);
      expect((await httpRoute(agent, "POST", "", sessionId, { answers: [{ interactionId: interactions[0]!.interactionId, optionId: "approve" }] })).status).toBe(200);
      await waitForSessionEvent(environment.client, id, (event) => event.type === "turn.end" && event.text.includes("second HTTP message"));
    } else {
      await expect(environment.client.workflow.getHandle(id).result()).rejects.toMatchObject({ cause: { type: "SESSION_USAGE_LIMIT_REACHED" } });
      const stream = await httpRoute(agent, "GET", "/stream", sessionId);
      expect(stream.status).toBe(200);
      const output = await stream.text();
      expect(output.match(/"type":"session.ended"/g)).toHaveLength(1);
      expect(output).toContain('"code":"SESSION_USAGE_LIMIT_REACHED"');
      expect(output).toContain('"outcome":"failed"');
    }
  }
});

test("a backgrounded selected-model delegation keeps its task during budget approval", async () => {
  const client = environment.client;
  const ref = { agent: "selected-budget", session: "detached-budget" };
  const workflowId = sessionWorkflowId(ref);
  const js = `
    await ctx.progress("ready");
    await ctx.sleep(3);
    return await ctx.agent("agent", { model: "selected", message: "call ping {}" });
  `;
  for await (const event of sendMessage(client, { ...ref, auth, approvals: true, text: "call foreground " + JSON.stringify({ js }) })) {
    if (event.type === "call.progress" && event.output === "ready") {
      await submitMessage(client, { ...ref, auth, approvals: true, text: "say steering received" });
    }
  }
  const interactions = () => pendingInteractions(client, ref, auth);
  await expect.poll(interactions).toMatchObject([
    { request: { kind: "budget" }, origin: { sessionId: expect.any(String) } },
  ]);
  const [childPrompt] = await interactions();
  const snapshot = await getTurnState(client, ref);
  expect(snapshot.workingTasks).toEqual([expect.objectContaining({ tool: "foreground" })]);
  const taskId = snapshot.workingTasks![0]!.id;
  await respond(client, { ...ref, auth, answers: [{ interactionId: childPrompt!.interactionId, optionId: "approve" }] });
  await waitForSessionEvent(client, workflowId, (event) =>
    event.type === "task.ended" && event.taskId === taskId && event.outcome === "completed");
  await expect.poll(interactions).toMatchObject([
    { request: { kind: "budget" }, subject: { turnId: expect.any(String) } },
  ]);
  const [parentPrompt] = await interactions();
  expect(parentPrompt?.origin).toBeUndefined();
  await respond(client, { ...ref, auth, answers: [{ interactionId: parentPrompt!.interactionId, optionId: "approve" }] });
  await waitForSessionEvent(client, workflowId, (event) => event.type === "turn.end");
  expect(selectedModel.doStreamCalls).toHaveLength(2);
});

const exhaustedCompaction = {
  cause: { type: "CompactionFailed", details: [{ reason: "session-usage-limit" }] },
};

test("manual compaction refuses a spent budget without changing history or opening a prompt", async () => {
  const ref = { agent: "manual-budget", session: "manual-refused" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.end" });
  const before = await getMessages(environment.client, ref);
  const summaries = mock.model.doGenerateCalls.length;
  await expect(compactSession(environment.client, { ...ref, auth })).rejects.toMatchObject(exhaustedCompaction);
  expect(await pendingInteractions(environment.client, ref, auth)).toEqual([]);
  expect(await getMessages(environment.client, ref)).toEqual(before);
  expect(mock.model.doGenerateCalls).toHaveLength(summaries);
  const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref));
  expect((await handle.describe()).status.name).toBe("RUNNING");
  if (process.env.TEVE_RECORD_BUDGET_HISTORY) {
    writeFileSync(new URL("./fixtures/histories/session-refused-manual-compaction.json.gz", import.meta.url),
      gzipSync(historyToJSON(await handle.fetchHistory())));
  }
});

test("manual compaction succeeds just under the limit and the summary spends the remaining window", async () => {
  const ref = { agent: "manual-budget", session: "manual-under-limit" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  const summaries = mock.model.doGenerateCalls.length;
  await compactSession(environment.client, { ...ref, auth });
  expect(mock.model.doGenerateCalls).toHaveLength(summaries + 1);
  await expect(compactSession(environment.client, { ...ref, auth })).rejects.toMatchObject(exhaustedCompaction);
  expect(mock.model.doGenerateCalls).toHaveLength(summaries + 1);
});

test("manual compaction succeeds after an approved continuation", async () => {
  const ref = { agent: "manual-budget", session: "manual-continued" };
  expect(await turn(ref, "first")).toMatchObject({ type: "turn.end" });
  expect(await turn(ref, "second")).toMatchObject({ type: "turn.end" });
  await expect(compactSession(environment.client, { ...ref, auth })).rejects.toMatchObject(exhaustedCompaction);
  expect(await turn(ref, "third")).toMatchObject({ type: "turn.paused" });
  const [prompt] = await pendingInteractions(environment.client, ref, auth);
  await respond(environment.client, { ...ref, auth, answers: [{ interactionId: prompt!.interactionId, optionId: "approve" }] });
  await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) => event.type === "turn.end" && event.text.includes("third"));
  const summaries = mock.model.doGenerateCalls.length;
  await compactSession(environment.client, { ...ref, auth });
  expect(mock.model.doGenerateCalls).toHaveLength(summaries + 1);
});

test("channel and HTTP manual compaction both settle with Eve's usage-limit reason", async () => {
  const agent = "manual-budget";
  const created = await httpRoute(agent, "POST", "", undefined, { message: "first" });
  const { sessionId } = await created.json() as { sessionId: string };
  const ref = { agent, session: sessionId };
  const id = sessionWorkflowId(ref);
  await waitForSessionEvent(environment.client, id, (event) => event.type === "turn.end");
  expect((await httpRoute(agent, "POST", "", sessionId, { message: "second" })).status).toBe(200);
  await waitForSessionEvent(environment.client, id, (event) => event.type === "turn.end" && event.text.includes("second"));
  const history = await getMessages(environment.client, ref);
  const summaries = mock.model.doGenerateCalls.length;

  const channel = sessionOperations({ agent, client: environment.client, taskQueue: DEFAULT_TASK_QUEUE, channel: "eve" });
  const channelReceipt = await channel.attachSession(sessionId).compact({ auth });
  const failed = async (deliveryId: string) => {
    const handle = environment.client.workflow.getHandle(id);
    await expect.poll(async () => (await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0))
      .events.map(([, event]) => event).filter((event) => event.type === "compact.delivery"), { timeout: 5_000 })
      .toContainEqual(expect.objectContaining({ id: deliveryId, outcome: "failed", reason: "session-usage-limit" }));
  };
  await failed(channelReceipt.deliveryId);

  const posted = await httpRoute(agent, "POST", "/compact", sessionId, {});
  expect(posted.status).toBe(200);
  const { deliveryId } = await posted.json() as { deliveryId: string };
  await failed(deliveryId);
  const stream = await httpRoute(agent, "GET", "/stream", sessionId, undefined, "?follow=false");
  expect(await stream.text()).toContain(JSON.stringify({ deliveryId, outcome: "failed", reason: "session-usage-limit" }));
  expect(mock.model.doGenerateCalls).toHaveLength(summaries);
  expect(await getMessages(environment.client, ref)).toEqual(history);
  expect(await pendingInteractions(environment.client, ref, auth)).toEqual([]);
});
