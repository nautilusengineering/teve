import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { customProvider, generateText, jsonSchema, Output, streamText, wrapProvider } from "ai";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createActivities } from "../src/activities.js";
import { clearSession, endSession, getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { KEEP_WARM_MAX_OUTPUT_TOKENS, keepWarmBody, keepWarmOptions, withoutLastAnswer } from "../src/keep-warm.js";
import { modelCacheProfile } from "../src/prompt-cache.js";
import { requestBodyMiddleware, takesKeepWarm } from "../src/request-body.js";
import { CACHE_TOPIC, type CacheEvent, EVENTS_TOPIC, MODEL_TOPIC } from "../src/types.js";
import { AgentRegistry, type ChannelHandler, createChannelHandler, createTeveWorker } from "../src/worker.js";
import { fakeAnthropic } from "./fake-anthropic.js";
import type { Inbound, PlatformCall } from "./fixtures/project/lib/chat-adapter.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const fake = fakeAnthropic();
const mock = createMockProvider({ "anthropic/claude": { provider: "gateway" } });
const provider = customProvider({
  languageModels: { "claude-sonnet-5-5": fake.anthropic("claude-sonnet-5-5") },
  fallbackProvider: mock.provider,
});
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let handler: ChannelHandler;

const CALLS = Symbol.for("teve.test.platform-calls");
const FAILS = Symbol.for("teve.test.usage-check-fails");
const calls: PlatformCall[] = ((globalThis as typeof globalThis & { [CALLS]?: PlatformCall[] })[CALLS] ??= []);

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  cpSync(new URL("./fixtures/keep-warm/agents", import.meta.url), path.join(root, "agents"), { recursive: true });
  writeFileSync(
    path.join(root, "agents", "waiter", "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";\n\nexport default defineAgent({ model: "claude-sonnet-5-5", allowClientTools: true, modelOptions: { promptCacheKeepWarm: { interval: "2 seconds" } } });\n`
  );
  const managed = path.join(root, "agents", "warm-managed");
  const reviewer = path.join(managed, "subagents", "reviewer");
  mkdirSync(reviewer, { recursive: true });
  mkdirSync(path.join(managed, "tools"));
  writeFileSync(path.join(managed, "tools", "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
  writeFileSync(path.join(managed, "agent.ts"), `
    export default { model: "claude-sonnet-5-5", modelOptions: { promptCacheKeepWarm: { interval: "2 seconds" } } };
  `);
  writeFileSync(path.join(reviewer, "agent.ts"), 'export default { model: "mock", description: "Review work." };');
  writeFileSync(path.join(managed, "instructions.md"), "Answer questions and delegate reviews.");

  const limited = path.join(root, "agents", "limited");
  mkdirSync(limited);
  writeFileSync(path.join(limited, "instructions.md"), "Answer questions.");
  writeFileSync(path.join(limited, "agent.ts"), `
    export default {
      model: "claude-sonnet-5-5", modelOptions: { promptCacheKeepWarm: { interval: "2 seconds" } },
      limits: { sessionUsage: () => globalThis[Symbol.for("teve.test.usage-check-fails")] === true ? "invalid" : false },
    };
  `);

  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  environment = await TestWorkflowEnvironment.createTimeSkipping();
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider });
  running = worker.run();
  handler = createChannelHandler({ registry, client });
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

type Ref = { agent: string; session: string };

const turn = async (ref: Ref, text: string, outputSchema?: Record<string, unknown>) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text, ...(outputSchema !== undefined && { outputSchema }) })) {
    outputs.push(output);
  }
  return outputs.filter((output) => output.type !== "text.delta");
};

const streamItems = async (ref: Ref) => {
  const stream = WorkflowStreamClient.create(client, sessionWorkflowId(ref));
  const end = await stream.getOffset();
  const items: { topic: string; offset: number; data: unknown }[] = [];
  if (end === 0) return items;
  for await (const item of stream.subscribe<unknown>(undefined, 0, { resultType: true })) {
    items.push({ topic: item.topic, offset: item.offset, data: item.topic === MODEL_TOPIC ? undefined : item.data });
    if (item.offset >= end - 1) break;
  }
  return items;
};

const cacheEvents = async (ref: Ref) =>
  (await streamItems(ref))
    .filter((item) => item.topic === CACHE_TOPIC)
    .map((item) => {
      const { at: _at, ...event } = item.data as CacheEvent;
      return "idleMs" in event ? (({ idleMs: _idle, ...sent }) => sent)(event) : event;
    });

const advance = (ms: number) => environment.sleep(ms);

const cached = (body: { tools?: unknown; system?: unknown; messages: unknown[]; output_config?: unknown; thinking?: unknown }) => ({
  tools: (body.tools as Record<string, unknown>[] | undefined)?.map(({ eager_input_streaming: _eager, ...tool }) => tool),
  system: body.system,
  messages: body.messages,
  output_config: body.output_config,
  thinking: body.thinking,
});

test("while a session waits, it sends the request of its last model call again, with no room for an answer", async () => {
  const ref = { agent: "warm", session: "replay" };
  fake.state.answer = "It is sunny.";
  expect((await turn(ref, "first w-replay")).at(-1)).toEqual({ type: "turn.end", text: "It is sunny." });
  expect((await turn(ref, "second")).at(-1)).toEqual({ type: "turn.end", text: "It is sunny." });
  const before = await getMessages(client, ref);
  const items = await streamItems(ref);

  await advance(2_100);
  await expect.poll(() => fake.warm("w-replay").length, { timeout: 10_000 }).toBeGreaterThan(0);
  const [request] = fake.warm("w-replay") as [(typeof fake.bodies)[number]];
  const last = fake.turns("w-replay").at(-1) as (typeof fake.bodies)[number];

  expect(request.max_tokens).toBe(0);
  expect(request.stream).toBeUndefined();
  expect(cached(request)).toEqual(cached(last));
  expect(JSON.stringify(cached(request))).toBe(JSON.stringify(cached(last)));
  expect(JSON.stringify(request.messages)).toContain('"cache_control"');
  expect(request.messages.map((message) => (message as { role: string }).role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(request)).not.toContain("keepWarm");

  expect(await getMessages(client, ref)).toEqual(before);
  await expect.poll(async () => (await cacheEvents(ref)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const after = await streamItems(ref);
  expect(after.slice(0, items.length)).toEqual(items);
  expect(after.slice(items.length).map((item) => item.topic)).toEqual(after.slice(items.length).map(() => CACHE_TOPIC));
  expect(after.filter((item) => item.topic === EVENTS_TOPIC)).toEqual(items.filter((item) => item.topic === EVENTS_TOPIC));
  expect((await cacheEvents(ref))[0]).toEqual({
    type: "keep-warm.sent",
    read: expect.any(Number),
    written: 0,
    uncached: 4,
    output: 0,
  });
  expect(((await cacheEvents(ref))[0] as { read: number }).read).toBeGreaterThan(0);

  expect((await turn(ref, "third")).at(-1)).toEqual({ type: "turn.end", text: "It is sunny." });
  expect((await getMessages(client, ref)).map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  const sent = fake.warm("w-replay").length;
  await advance(2_100);
  await expect.poll(() => fake.warm("w-replay").length, { timeout: 10_000 }).toBeGreaterThan(sent);
  expect(cached(fake.warm("w-replay").at(-1) as (typeof fake.bodies)[number])).toEqual(
    cached(fake.turns("w-replay").at(-1) as (typeof fake.bodies)[number])
  );
  await endSession(client, ref);
});

test("a per-message tool catalog is never replayed by keep-warm", async () => {
  const ref = { agent: "waiter", session: "client-tools-warm" };
  const tag = "w-client-tools";
  const outputs: SessionOutput[] = [];
  for await (const event of sendMessage(client, {
    ...ref, text: tag, auth: { authenticator: "test", principalType: "user", principalId: "requester", attributes: {} },
    clientTools: [{
      name: "client_summary", description: "Fetch a summary in the app.",
      inputSchema: { type: "object" }, outputSchema: { type: "string" },
    }],
  })) outputs.push(event);
  expect(outputs.at(-1)?.type).toBe("turn.end");
  expect(JSON.stringify(fake.turns(tag).at(-1)?.tools)).toContain("client_summary");
  await advance(2_600);
  expect(fake.warm(tag)).toHaveLength(0);
  expect((await turn(ref, "ordinary follow-up")).at(-1)?.type).toBe("turn.end");
  await advance(2_100);
  await expect.poll(() => fake.warm(tag).length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(JSON.stringify(fake.warm(tag))).not.toContain("client_summary");
  await endSession(client, ref);
});

test("the requests stop when the session has waited for `maxIdle`", async () => {
  const ref = { agent: "brief", session: "limit" };
  await turn(ref, "hello w-limit");

  await advance(2_100);
  await expect.poll(() => fake.warm("w-limit").length, { timeout: 10_000 }).toBe(1);
  await advance(2_100);
  await expect.poll(() => fake.warm("w-limit").length, { timeout: 10_000 }).toBe(2);
  await advance(2_000);
  await expect
    .poll(async () => (await cacheEvents(ref)).at(-1), { timeout: 10_000 })
    .toEqual({ type: "keep-warm.ended", reason: "idle-limit" });
  await advance(5_000);
  expect(fake.warm("w-limit")).toHaveLength(2);

  const events = (await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory()).events ?? [];
  const requests = events.flatMap((event, index) =>
    event.activityTaskScheduledEventAttributes?.activityType?.name === "invokeModel" ? [index] : []
  );
  expect(requests).toHaveLength(2);
  const [first, second] = requests as [number, number];
  expect(second - first).toBe(11);
  const kinds = (event: (typeof events)[number]) =>
    Object.keys(event).find((key) => key.endsWith("EventAttributes") && event[key as keyof typeof event] != null);
  expect(events.slice(first, second).map(kinds)).toEqual([
    "activityTaskScheduledEventAttributes",
    "activityTaskStartedEventAttributes",
    "activityTaskCompletedEventAttributes",
    "workflowTaskScheduledEventAttributes",
    "workflowTaskStartedEventAttributes",
    "workflowTaskCompletedEventAttributes",
    "timerStartedEventAttributes",
    "timerFiredEventAttributes",
    "workflowTaskScheduledEventAttributes",
    "workflowTaskStartedEventAttributes",
    "workflowTaskCompletedEventAttributes",
  ]);

  expect((await cacheEvents(ref)).map((event) => event.type)).toEqual(["keep-warm.sent", "keep-warm.sent", "keep-warm.ended"]);
  expect((await cacheEvents(ref)).at(-1)).toEqual({ type: "keep-warm.ended", reason: "idle-limit" });

  await turn(ref, "again");
  await advance(2_100);
  await expect.poll(() => fake.warm("w-limit").length, { timeout: 10_000 }).toBeGreaterThan(2);
  await endSession(client, ref);
});

test("a managed turn keeps the same task tool list in its keep-warm request", async () => {
  const ref = { agent: "warm-managed", session: "managed-tool-cache" };
  const marker = "w-managed-tools";
  const copy = registry.get(ref.agent).manifest.tasks?.targets.find(({ name }) => name === "agent");
  expect(copy).toBeDefined();
  expect(registry.get(copy!.agent).keepWarm).toBeUndefined();
  await turn(ref, marker);
  await advance(2_100);
  await expect.poll(() => fake.warm(marker).length, { timeout: 10_000 }).toBeGreaterThan(0);
  const request = fake.turns(marker).at(-1)!;
  for (const name of ["reviewer", "eve__task_wait", "eve__task_cancel"]) {
    expect(JSON.stringify(request.tools)).toContain(name);
  }
  expect(cached(fake.warm(marker)[0]!)).toEqual(cached(request));
  await endSession(client, ref);
}, 15_000);

test("a clear ends the requests, and a session with no model call sends none", async () => {
  const ref = { agent: "warm", session: "cleared" };
  await turn(ref, "hello w-cleared");
  await advance(2_100);
  await expect.poll(() => fake.warm("w-cleared").length, { timeout: 10_000 }).toBeGreaterThan(0);

  await clearSession(client, ref);
  await advance(1_000);
  const sent = fake.warm("w-cleared").length;
  await advance(5_000);
  expect(fake.warm("w-cleared")).toHaveLength(sent);
  expect(await getMessages(client, ref)).toEqual([]);
  await endSession(client, ref);
});

test("a turn whose model call failed, and a model call that used no cache, start no requests", async () => {
  const failed = { agent: "warm", session: "down" };
  fake.state.down = true;
  try {
    expect((await turn(failed, "hello w-down")).at(-1)).toMatchObject({ type: "turn.error" });
  } finally {
    fake.state.down = false;
  }
  const short = { agent: "warm", session: "short" };
  fake.state.caches = false;
  try {
    expect((await turn(short, "hello w-short")).at(-1)).toMatchObject({ type: "turn.end" });
  } finally {
    fake.state.caches = true;
  }
  await advance(5_000);
  expect(fake.warm("w-down")).toHaveLength(0);
  expect(fake.warm("w-short")).toHaveLength(0);
  expect(await cacheEvents(failed)).toEqual([]);
  expect(await cacheEvents(short)).toEqual([]);

  expect((await turn(short, "again")).at(-1)).toMatchObject({ type: "turn.end" });
  await advance(2_100);
  await expect.poll(() => fake.warm("w-short").length, { timeout: 10_000 }).toBeGreaterThan(0);
  await endSession(client, failed);
  await endSession(client, short);
});

test("a request that reads nothing from the cache is the last one", async () => {
  const ref = { agent: "warm", session: "missed" };
  fake.state.reads = false;
  try {
    await turn(ref, "hello w-missed");
    await advance(2_100);
    await expect
      .poll(async () => (await cacheEvents(ref)).at(-1), { timeout: 10_000 })
      .toEqual({ type: "keep-warm.ended", reason: "missed" });
    expect((await cacheEvents(ref))[0]).toMatchObject({ type: "keep-warm.sent", read: 0 });
    await advance(5_000);
    expect(fake.warm("w-missed")).toHaveLength(1);
  } finally {
    fake.state.reads = true;
  }
  await endSession(client, ref);
});

test("a request that Anthropic refuses is the last one, and the session goes on", async () => {
  const ref = { agent: "warm", session: "refused" };
  fake.state.fails = true;
  try {
    await turn(ref, "hello w-refused");
    await advance(2_100);
    await advance(10_000);
    await expect
      .poll(async () => (await cacheEvents(ref)).at(-1), { timeout: 10_000 })
      .toEqual({ type: "keep-warm.ended", reason: "failed" });
    expect((await cacheEvents(ref))[0]).toEqual({ type: "keep-warm.failed", message: "Anthropic refused the request." });
  } finally {
    fake.state.fails = false;
  }
  expect((await turn(ref, "still there?")).at(-1)).toMatchObject({ type: "turn.end" });
  await endSession(client, ref);
});

test("a session that answers with the provider's structured output keeps the schema, and asks for one token", async () => {
  const ref = { agent: "native", session: "schema" };
  const schema = { type: "object", properties: { count: { type: "number" } }, required: ["count"], additionalProperties: false };
  fake.state.answer = '{"count":1}';
  expect((await turn(ref, "count w-schema", schema)).at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 1 } });

  await advance(2_100);
  await expect.poll(() => fake.warm("w-schema").length, { timeout: 10_000 }).toBeGreaterThan(0);
  const [request] = fake.warm("w-schema") as [(typeof fake.bodies)[number]];
  const last = fake.turns("w-schema").at(-1) as (typeof fake.bodies)[number];
  expect(request.max_tokens).toBe(1);
  expect(request.output_config).toEqual({ effort: "low", format: { type: "json_schema", schema } });
  expect(JSON.stringify(cached(request))).toBe(JSON.stringify(cached(last)));
  expect(JSON.stringify(request.system)).toContain('"ttl":"1h"');
  expect((await cacheEvents(ref))[0]).toMatchObject({ type: "keep-warm.sent", written: 0, output: 1 });
  await advance(2_100);
  await expect.poll(() => fake.warm("w-schema").length, { timeout: 10_000 }).toBeGreaterThan(1);
  expect(await getMessages(client, ref)).toHaveLength(2);
  fake.state.answer = "ok";
  await endSession(client, ref);
});

test("a tool call in the answer to a keep-warm request does not run", async () => {
  const ref = { agent: "warm", session: "tool-call" };
  fake.state.toolCall = { name: "get_weather", input: { city: "Paris" } };
  expect((await turn(ref, "hello w-tool-call")).at(-1)).toMatchObject({ type: "turn.end" });
  const events = (await streamItems(ref)).filter((item) => item.topic === EVENTS_TOPIC);

  await advance(2_100);
  await expect.poll(async () => (await cacheEvents(ref)).length, { timeout: 10_000 }).toBeGreaterThan(0);
  fake.state.toolCall = undefined;
  expect((await cacheEvents(ref))[0]).toMatchObject({ type: "keep-warm.sent" });
  expect((await streamItems(ref)).filter((item) => item.topic === EVENTS_TOPIC)).toEqual(events);
  expect(await getMessages(client, ref)).toHaveLength(2);
  await endSession(client, ref);
});

test("a session of a chat channel posts nothing for a keep-warm request", async () => {
  const thread = "test:warm-1";
  const inThread = () => calls.filter((call) => call.threadId === thread);
  fake.state.answer = "Hello from the channel.";
  const body: Inbound = { kind: "message", thread, id: "m-1", text: "hello w-channel" };
  const response = await handler(new Request("http://localhost/eve/v1/test", { method: "POST", body: JSON.stringify(body) }));
  expect(response?.status).toBe(200);
  await handler.settled();
  await expect.poll(() => JSON.stringify(inThread()), { timeout: 10_000 }).toContain("Hello from the channel.");
  const ref = { agent: "waiter", session: "chat:test:warm-1" };
  await expect.poll(async () => (await getMessages(client, ref)).length, { timeout: 10_000 }).toBe(2);
  const posted = inThread().length;

  await advance(2_100);
  await expect.poll(() => fake.warm("w-channel").length, { timeout: 10_000 }).toBeGreaterThan(0);
  await advance(2_100);
  await expect.poll(() => fake.warm("w-channel").length, { timeout: 10_000 }).toBeGreaterThan(1);
  expect(inThread()).toHaveLength(posted);
  expect(await getMessages(client, ref)).toHaveLength(2);
  fake.state.answer = "ok";
  await endSession(client, ref);
});

test("an agent without the option, a model of the AI Gateway, and a model with no breakpoints keep nothing warm", async () => {
  const without = fake.bodies.filter((body) => body.stream !== true).length;
  await turn({ agent: "off", session: "none" }, "hello w-off");
  await turn({ agent: "gateway", session: "none" }, "hello");
  await turn({ agent: "other", session: "none" }, "hello");
  await advance(5_000);

  expect(fake.warm("w-off")).toHaveLength(0);
  expect(fake.bodies.filter((body) => body.stream !== true)).toHaveLength(without);
  expect(mock.model.doGenerateCalls).toHaveLength(0);
  expect(mock.models["anthropic/claude"]?.doGenerateCalls).toHaveLength(0);
  for (const agent of ["off", "gateway", "other"]) {
    expect(await cacheEvents({ agent, session: "none" })).toEqual([]);
    await endSession(client, { agent, session: "none" });
  }
});

test("the worker gives a session the settings only for a model that it can keep warm", async () => {
  const model = (modelId: string) => provider.languageModel(modelId);
  const { loadAgent } = createActivities(registry, {
    modelProfile: (modelId, promptCache) => modelCacheProfile(model(modelId), promptCache),
    keepsWarm: (modelId) => takesKeepWarm(model(modelId)),
  });

  expect((await loadAgent("warm")).cacheKeepWarm).toEqual({ intervalMs: 2_000, maxIdleMs: 60_000, ttlMs: 300_000 });
  expect((await loadAgent("native")).cacheKeepWarm).toEqual({ intervalMs: 2_000, maxIdleMs: 86_400_000, ttlMs: 3_600_000 });
  expect(await loadAgent("off")).not.toHaveProperty("cacheKeepWarm");
  expect((await loadAgent("gateway")).modelProfile).toMatchObject({ gateway: true, anthropicCache: { ttl: "1h" } });
  expect(await loadAgent("gateway")).not.toHaveProperty("cacheKeepWarm");
  expect(await loadAgent("other")).not.toHaveProperty("cacheKeepWarm");
  expect((await loadAgent("coder")).harness).toBe("claude-code");
  expect(await loadAgent("coder")).not.toHaveProperty("cacheKeepWarm");
});

test("the middleware sets `max_tokens` for `@ai-sdk/anthropic`, and sends nothing for another provider's model", async () => {
  const wrapped = wrapProvider({ provider, languageModelMiddleware: [requestBodyMiddleware()] });
  const sent = fake.bodies.length;
  const warm = { providerOptions: keepWarmOptions({ anthropic: { effort: "low" } }), maxOutputTokens: KEEP_WARM_MAX_OUTPUT_TOKENS, maxRetries: 0 };

  const plain = await generateText({ model: wrapped.languageModel("claude-sonnet-5-5"), prompt: "hi", ...warm });
  expect(fake.bodies).toHaveLength(sent + 1);
  expect(fake.bodies.at(-1)).toMatchObject({ max_tokens: 0, output_config: { effort: "low" } });
  expect(plain.text).toBe("");
  expect(plain.usage.inputTokenDetails.cacheReadTokens).toBeGreaterThan(0);
  expect(plain.usage.outputTokens).toBe(0);

  const schema: Record<string, unknown> = {
    type: "object",
    properties: { count: { type: "number", description: "How many." } },
    required: ["count"],
    additionalProperties: false,
  };
  await generateText({
    model: wrapped.languageModel("claude-sonnet-5-5"),
    prompt: "hi",
    output: Output.object({ schema: jsonSchema(schema) }),
    ...warm,
  }).catch(() => undefined);
  expect(fake.bodies.at(-1)?.max_tokens).toBe(1);
  expect(JSON.stringify(fake.bodies.at(-1)?.output_config?.format?.schema)).toBe(JSON.stringify(schema));

  await generateText({ model: provider.languageModel("claude-sonnet-5-5"), prompt: "hi", ...warm });
  expect(fake.bodies.at(-1)?.max_tokens).toBe(1);

  const other = await generateText({ model: wrapped.languageModel("anthropic/claude"), prompt: "hi", ...warm });
  expect(mock.models["anthropic/claude"]?.doGenerateCalls).toHaveLength(0);
  expect(other.usage.inputTokenDetails.cacheReadTokens).toBe(0);
  expect(takesKeepWarm(provider.languageModel("claude-sonnet-5-5"))).toBe(true);
  expect(takesKeepWarm(provider.languageModel("anthropic/claude"))).toBe(false);

  await streamText({ model: wrapped.languageModel("claude-sonnet-5-5"), prompt: "hi", onError: () => undefined }).consumeStream();
  expect(fake.bodies.at(-1)).toMatchObject({ stream: true });
  expect(fake.bodies.at(-1)?.max_tokens).toBeGreaterThan(1);
});

test("a keep-warm request ends with the last message of a user or of a tool", () => {
  expect(keepWarmBody({ max_tokens: 1, model: "m" })).toEqual({ max_tokens: 0, model: "m" });
  expect(keepWarmBody({ max_tokens: 64_000, output_config: { effort: "low" } }).max_tokens).toBe(0);
  expect(keepWarmBody({ max_tokens: 1, output_config: { format: { type: "json_schema" } } }).max_tokens).toBe(1);

  const user = { role: "user" as const, content: "hi" };
  const assistant = { role: "assistant" as const, content: "hello" };
  const result = { role: "tool" as const, content: [] };
  expect(withoutLastAnswer([user, assistant])).toEqual([user]);
  expect(withoutLastAnswer([user, assistant, assistant])).toEqual([user]);
  expect(withoutLastAnswer([user, assistant, user])).toEqual([user, assistant, user]);
  expect(withoutLastAnswer([user, assistant, result])).toEqual([user, assistant, result]);
  expect(withoutLastAnswer([])).toEqual([]);
});

test("a usage limit check that fails while the session waits stops the requests and keeps the session open", async () => {
  const ref = { agent: "limited", session: "usage-check" };
  const flags = globalThis as typeof globalThis & { [FAILS]?: boolean };
  expect((await turn(ref, "hello w-usage-check")).at(-1)).toMatchObject({ type: "turn.end" });
  flags[FAILS] = true;
  try {
    await advance(2_100);
    await expect.poll(async () => (await cacheEvents(ref)).at(-1), { timeout: 30_000 })
      .toEqual({ type: "keep-warm.ended", reason: "failed" });
  } finally {
    delete flags[FAILS];
  }
  expect(fake.warm("w-usage-check")).toHaveLength(0);
  expect((await client.workflow.getHandle(sessionWorkflowId(ref)).describe()).status.name).toBe("RUNNING");
  expect((await turn(ref, "again")).at(-1)).toMatchObject({ type: "turn.end" });
  expect(await getMessages(client, ref)).toHaveLength(4);
  await endSession(client, ref);
});
