import { cpSync, rmSync, writeFileSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { createAnthropic } from "@ai-sdk/anthropic";
import { customProvider } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import type { ModelPart } from "../src/model-activity.js";
import { promptCaching } from "../src/prompt-cache.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider({ "anthropic/claude": { provider: "gateway" } });

const recovery = new MockLanguageModelV4({
  modelId: "recovery",
  doStream: async ({ prompt }) => {
    const last = JSON.stringify(prompt.at(-1));
    const correcting = last.includes("Call eve__reply");
    const input = JSON.stringify(prompt.find(({ role }) => role === "user"));
    const weather = last.includes("weather in Paris") || (correcting && input.includes("repeat tool"));
    const invalid = input.includes("invalid first") && !prompt.some(({ role }) => role === "tool");
    const toolName = weather ? "get_weather" : correcting ? "eve__reply" : undefined;
    const parts: ModelPart[] = toolName === undefined
      ? [
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "There are two." },
          { type: "text-end", id: "answer" },
        ]
      : [{
          type: "tool-call", toolName, toolCallId: `call-${prompt.length}`,
          input: JSON.stringify(weather ? { city: "Paris" } : { count: invalid ? "two" : 2 }),
        }];
    return {
      stream: convertArrayToReadableStream<ModelPart>([
        { type: "stream-start", warnings: [] },
        ...parts,
        {
          type: "finish",
          finishReason: { unified: last.includes("truncated") ? "length" : toolName ? "tool-calls" : "stop", raw: undefined },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 5, text: 5, reasoning: 0 },
          },
        },
      ]),
    };
  },
});

const anthropicBodies: { output_config?: { effort?: string; format?: { type: string; schema: unknown } }; tools?: { name: string }[] }[] = [];
let anthropicAnswer = "";
const sse = (events: Record<string, unknown>[]) =>
  events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
const anthropic = createAnthropic({
  apiKey: "not-a-key",
  fetch: async (_url, init) => {
    anthropicBodies.push(JSON.parse(String(init?.body)));
    const usage = { input_tokens: 10, output_tokens: 1 };
    const message = { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage };
    const body = sse([
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: anthropicAnswer } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]);
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  },
});
const provider = customProvider({
  languageModels: { "claude-sonnet-5-5": anthropic("claude-sonnet-5-5"), recovery },
  fallbackProvider: mock.provider,
});
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("structured-output");
  cpSync(`${root}/agents/native`, `${root}/agents/recovery`, { recursive: true });
  writeFileSync(`${root}/agents/recovery/agent.ts`, 'export default { model: "recovery", maxSteps: 3 };');
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const SCHEMA = {
  type: "object",
  properties: {
    count: { type: "number", description: "How many." },
    note: { description: "A word about the count.", type: "string" },
  },
  required: ["count"],
  additionalProperties: false,
  description: "A count.",
};

const turn = async (agent: string, session: string, text: string, outputSchema?: Record<string, unknown>) => {
  const outputs: SessionOutput[] = [];
  const options = { agent, session, text, ...(outputSchema !== undefined && { outputSchema }) };
  for await (const output of sendMessage(client, options)) outputs.push(output);
  return outputs;
};
const events = (outputs: SessionOutput[]) => outputs.filter((output) => output.type !== "text.delta");

type Call = (typeof mock.model.doStreamCalls)[number];
const lastCall = (modelId?: string) => (modelId === undefined ? mock.model : mock.models[modelId])?.doStreamCalls.at(-1) as Call;
const toolNames = (call: Call) => (call.tools ?? []).map((tool) => tool.name);

async function markers(agent: string, session: string): Promise<string[]> {
  const history = await client.workflow.getHandle(sessionWorkflowId({ agent, session })).fetchHistory();
  return (history.events ?? []).flatMap((event) => {
    const marker = event.markerRecordedEventAttributes;
    const data = marker?.markerName === "core_patch" ? marker.details?.["patch-data"]?.payloads?.[0]?.data : undefined;
    return data ? [(JSON.parse(Buffer.from(data).toString("utf8")) as { id: string }).id] : [];
  });
}

test('with `structuredOutput: "provider"`, the model call asks the provider for the answer and has no reply tool', async () => {
  const outputs = await turn("native", "answer", 'say {"count":2,"note":"two"}', SCHEMA);

  expect(events(outputs)).toEqual([
    { type: "message.user", text: 'say {"count":2,"note":"two"}', id: expect.any(String) },
    { type: "turn.end", text: "", data: { count: 2, note: "two" } },
  ]);

  const call = lastCall();
  expect(call.responseFormat).toEqual({ type: "json", schema: SCHEMA });
  expect(JSON.stringify(call.responseFormat?.type === "json" && call.responseFormat.schema)).toBe(JSON.stringify(SCHEMA));
  expect(toolNames(call)).toEqual(["get_weather"]);
  expect(call.providerOptions).toEqual({ anthropic: { effort: "low" } });

  const messages = await getMessages(client, { agent: "native", session: "answer" });
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  expect(await markers("native", "answer")).toEqual(["compaction"]);
});

test("the provider's answer can follow a tool call of the same turn", async () => {
  const outputs = await turn("native", "tool", "weather in Paris", SCHEMA);

  expect(events(outputs).map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "turn.error"]);
  expect(mock.model.doStreamCalls.slice(-2).map((call) => call.responseFormat?.type)).toEqual(["json", "json"]);
});

test("a provider's answer that does not match the schema fails the turn, as a missing reply does", async () => {
  const failed = { type: "turn.error", message: "The agent could not produce a result matching the requested schema." };

  expect(events(await turn("native", "broken", 'say {"count":"two"}', SCHEMA)).at(-1)).toEqual(failed);
  expect(events(await turn("native", "broken", "say I counted two.", SCHEMA)).at(-1)).toEqual(failed);
  expect(events(await turn("native", "broken", 'say {"count":3}', SCHEMA)).at(-1)).toEqual({
    type: "turn.end",
    text: "",
    data: { count: 3 },
  });
});

test("a message with no `outputSchema` gets a plain model call from the same agent", async () => {
  expect(events(await turn("native", "plain", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });

  const call = lastCall();
  expect(call.responseFormat).toBeUndefined();
  expect(call.providerOptions).toEqual({ anthropic: { effort: "low" } });
});

test("an agent with the default setting still answers with the reply tool", async () => {
  const outputs = await turn("reply", "answer", 'call eve__reply {"count":2}', SCHEMA);

  expect(events(outputs).at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2 } });
  const call = lastCall();
  expect(toolNames(call)).toEqual(["eve__reply"]);
  expect(call.responseFormat).toBeUndefined();
  expect(call.providerOptions).toEqual({ anthropic: { effort: "low" } });

  expect(await markers("reply", "answer")).not.toContain("retry-missing-structured-reply");
});

const missingReply = { type: "turn.error", message: "The agent could not produce a result matching the requested schema." };

test("a missing reply gets two corrections per turn, even after a prior successful reply", async () => {
  await turn("reply", "missing", 'call eve__reply {"count":2}', SCHEMA);
  for (const text of ['say {"count":2}', "say two"]) {
    const before = mock.model.doStreamCalls.length;
    expect(events(await turn("reply", "missing", text, SCHEMA)).at(-1)).toEqual(missingReply);
    expect(mock.model.doStreamCalls.length - before).toBe(3);
  }
  expect(await markers("reply", "missing")).toContain("retry-missing-structured-reply");
});

test("a correction sees the completed work and can deliver only the structured reply", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery", "corrected", "weather in Paris", SCHEMA));
  expect(outputs.map(({ type }) => type)).toEqual(["message.user", "tool.call", "tool.result", "turn.end"]);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2 } });
  const calls = recovery.doStreamCalls.slice(before);
  expect(calls.map(toolNames)).toEqual([["get_weather", "eve__reply"], ["get_weather", "eve__reply"], ["eve__reply"]]);
  const prompt = calls.at(-1)!.prompt;
  expect(JSON.stringify(prompt)).toContain("temperatureC");
  expect(JSON.stringify(prompt)).toContain("There are two.");
  expect(JSON.stringify(prompt.at(-1))).toContain("Do not repeat completed work");
  expect(JSON.stringify(await getMessages(client, { agent: "recovery", session: "corrected" }))).not.toContain("Do not repeat completed work");
});

test("a correction cannot repeat a tool or exceed the remaining model step budget", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery", "blocked", "weather in Paris, repeat tool", SCHEMA));
  expect(outputs.filter(({ type }) => type === "tool.call")).toHaveLength(1);
  expect(outputs.at(-1)).toEqual(missingReply);
  expect(recovery.doStreamCalls.length - before).toBe(3);
});

test("an invalid correction spends one attempt and only a validated reply settles the turn", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery", "invalid", "invalid first correction", SCHEMA));
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2 } });
  const calls = recovery.doStreamCalls.slice(before);
  expect(calls).toHaveLength(3);
  for (const call of calls.slice(1)) expect(JSON.stringify(call.prompt.at(-1))).toContain("Call eve__reply");
});

test("a length finish does not trigger a missing reply correction", async () => {
  const before = recovery.doStreamCalls.length;
  expect(events(await turn("recovery", "length", "truncated", SCHEMA)).at(-1)).toEqual(missingReply);
  expect(recovery.doStreamCalls.length - before).toBe(1);
});

test("the request to Anthropic has the schema with its keys in the caller's order", async () => {
  anthropicAnswer = '{"count":2,"note":"two"}';
  const outputs = await turn("anthropic", "order", "count", SCHEMA);
  expect(events(outputs).at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2, note: "two" } });

  const body = anthropicBodies.at(-1);
  expect(body?.output_config?.effort).toBe("low");
  expect(body?.output_config?.format?.type).toBe("json_schema");
  expect(JSON.stringify(body?.output_config?.format?.schema)).toBe(JSON.stringify(SCHEMA));
  expect((body?.tools ?? []).map((tool) => tool.name)).toEqual([]);

  const other = { type: "object", properties: { count: { description: "How many.", type: "number" } }, required: ["count"], additionalProperties: false };
  anthropicAnswer = '{"count":3}';
  expect(events(await turn("anthropic", "order", "again", other)).at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 3 } });
  expect(JSON.stringify(anthropicBodies.at(-1)?.output_config?.format?.schema)).toBe(JSON.stringify(other));
});

test("the summary of a compaction gets the agent's provider options", async () => {
  const long = (label: string) => `${label} ${"word ".repeat(240)}`.trim();
  await turn("summarizer", "long", long("one"));
  const before = mock.model.doGenerateCalls.length;

  const outputs = await turn("summarizer", "long", "the second message");
  expect(events(outputs).map((output) => output.type)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
  expect(mock.model.doGenerateCalls).toHaveLength(before + 1);
  expect(mock.model.doGenerateCalls.at(-1)?.providerOptions).toEqual({ anthropic: { effort: "low" } });
});

test("the agent's provider options join the Gateway's automatic caching", async () => {
  await turn("gateway", "auto", "hello");
  expect(lastCall("anthropic/claude").providerOptions).toEqual({
    anthropic: { effort: "low" },
    gateway: { order: ["anthropic"], caching: "auto", cacheAnchorMessageIndex: 0 },
  });
});

test("the agent's provider options and the cache option merge as in eve", () => {
  const own = { anthropic: { effort: "low" }, gateway: { caching: "auto", order: ["anthropic"] } };

  const direct = promptCaching({ gateway: false, provider: "anthropic", anthropicCache: { ttl: "5m" } });
  expect(direct.providerOptions(own)).toEqual(own);
  expect(direct.providerOptions()).toBeUndefined();
  expect(promptCaching(undefined).providerOptions(own)).toEqual(own);

  const auto = promptCaching({ gateway: true, provider: "anthropic" });
  expect(auto.providerOptions()).toEqual({ gateway: { caching: "auto", cacheAnchorMessageIndex: 0 } });
  expect(auto.providerOptions({ gateway: { caching: false } })).toEqual({ gateway: { caching: false } });

  const marked = promptCaching({ gateway: true, provider: "anthropic", anthropicCache: { ttl: "1h" } });
  expect(marked.providerOptions(own)).toEqual({ anthropic: { effort: "low" }, gateway: { order: ["anthropic"] } });
});
