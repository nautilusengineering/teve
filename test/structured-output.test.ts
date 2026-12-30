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
type Call = (typeof mock.model.doStreamCalls)[number];

const correction = "Your reply wasn't delivered because text doesn't reach the caller on this turn. Call eve__reply with your final answer in the required structure. Do not repeat completed work and do not mention this notice.";
const userText = (message: Call["prompt"][number] | undefined) =>
  message?.role === "user" ? message.content.map((part) => part.type === "text" ? part.text : "").join("") : undefined;
const corrections = (call: Call) => call.prompt.map(userText).filter((text) => text === correction);

const recovery = new MockLanguageModelV4({
  modelId: "recovery",
  doStream: async ({ prompt }) => {
    const last = prompt.at(-1);
    const texts = prompt.map(userText).filter((text) => text !== undefined);
    const input = texts.findLast((text) => text !== correction && !text.startsWith("Your previous response reached"));
    const noticeCount = texts.filter((text) => text === correction).length;
    const correcting = userText(last) === correction;
    const previousTool = last?.role === "tool" ? last.content.find((part) => part.type === "tool-result")?.toolName : undefined;
    let toolName: string | undefined;
    let toolInput: unknown;
    if (userText(last) === "weather in Paris" || (input === "keep trying" && correcting && noticeCount === 1)) {
      toolName = "get_weather";
      toolInput = { city: "Paris" };
    } else if ((input === "weather in Paris" && correcting) || (input === "keep trying" && correcting)) {
      toolName = "get_count";
      toolInput = {};
    } else if (
      (input === "weather in Paris" && previousTool === "get_count") ||
      (input === "invalid first correction" && (correcting || last?.role === "tool"))
    ) {
      toolName = "eve__reply";
      toolInput = { count: input === "invalid first correction" && correcting && noticeCount === 1 ? "two" : 2 };
    }
    const parts: ModelPart[] = toolName === undefined
      ? [
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "There are two." },
          { type: "text-end", id: "answer" },
        ]
      : [{ type: "tool-call", toolName, toolCallId: `call-${prompt.length}`, input: JSON.stringify(toolInput) }];
    return {
      stream: convertArrayToReadableStream<ModelPart>([
        { type: "stream-start", warnings: [] },
        ...parts,
        {
          type: "finish",
          finishReason: { unified: input === "truncated" ? "length" : toolName ? "tool-calls" : "stop", raw: undefined },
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
  writeFileSync(`${root}/agents/recovery/tools/get_count.ts`, `
    import { defineTool } from "@nautilusengineering/teve";
    import { z } from "zod";
    export default defineTool({
      description: "Look up the count.",
      inputSchema: z.object({}),
      execute: () => ({ count: 2 }),
    });
  `);
  cpSync(`${root}/agents/recovery`, `${root}/agents/recovery-budget`, { recursive: true });
  writeFileSync(`${root}/agents/recovery-budget/agent.ts`, 'export default { model: "recovery", maxSteps: 3 };');
  writeFileSync(`${root}/agents/recovery/agent.ts`, `
    export default {
      model: "recovery",
      maxSteps: 6,
      prepareStep({ session, stepNumber }) {
        if (session.name === "directed" && stepNumber === 2) {
          return { toolChoice: { type: "tool", toolName: "get_count" } };
        }
      },
    };
  `);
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
  expect(await markers("native", "answer")).toEqual(["compaction", "count-model-failure-recovery", "eve-media-token-estimates"]);
});

test("the provider's answer can follow a tool call of the same turn", async () => {
  const outputs = await turn("native", "tool", "weather in Paris", SCHEMA);

  expect(events(outputs).map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "turn.error"]);
  expect(mock.model.doStreamCalls.slice(-2).map((call) => call.responseFormat?.type)).toEqual(["json", "json"]);
});

test("a provider's answer that does not match the schema fails the turn, as a missing reply does", async () => {
  const failed = { type: "turn.error", message: "The agent could not produce a result matching the requested schema." };

  for (const text of ['say {"count":"two"}', "say I counted two."]) {
    const before = mock.model.doStreamCalls.length;
    expect(events(await turn("native", "broken", text, SCHEMA)).at(-1)).toEqual(failed);
    const calls = mock.model.doStreamCalls.slice(before);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.responseFormat?.type).toBe("json");
    expect(corrections(calls[0]!)).toEqual([]);
  }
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

const missingReply = { type: "turn.error", code: "OUTPUT_SCHEMA_NOT_FULFILLED", message: "The agent could not produce a result matching the requested schema." };

test("a missing reply gets two corrections per turn, even after a prior successful reply", async () => {
  await turn("reply", "missing", 'call eve__reply {"count":2}', SCHEMA);
  for (const [text, prior] of [['say {"count":2}', 0], ["say two", 2]] as const) {
    const before = mock.model.doStreamCalls.length;
    expect(events(await turn("reply", "missing", text, SCHEMA)).at(-1)).toEqual(missingReply);
    const calls = mock.model.doStreamCalls.slice(before);
    expect(calls.map((call) => corrections(call).length)).toEqual([prior, prior + 1, prior + 2]);
  }
  expect(await markers("reply", "missing")).toContain("retry-missing-structured-reply");
});

test("a correction keeps normal tools and completed work in model history", async () => {
  const before = recovery.doStreamCalls.length;
  const ref = { agent: "recovery", session: "corrected" };
  const outputs = events(await turn(ref.agent, ref.session, "weather in Paris", SCHEMA));
  expect(outputs.map(({ type }) => type)).toEqual(["message.user", "tool.call", "tool.result", "tool.call", "tool.result", "turn.end"]);
  expect(outputs.filter((output) => output.type === "tool.result").map(({ tool }) => tool)).toEqual(["get_weather", "get_count"]);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2 } });
  const calls = recovery.doStreamCalls.slice(before);
  expect(calls).toHaveLength(4);
  for (const call of calls) {
    expect(toolNames(call)).toEqual(["get_count", "get_weather", "eve__reply"]);
    expect(call.toolChoice).toEqual({ type: "auto" });
  }
  expect(calls.map((call) => corrections(call).length)).toEqual([0, 0, 1, 1]);
  expect(userText(calls[2]?.prompt.at(-1))).toBe(correction);
  expect(calls[3]?.prompt.at(-1)?.role).toBe("tool");
  expect(JSON.stringify(calls[2]?.prompt)).toContain("temperatureC");
  expect(JSON.stringify(calls[2]?.prompt)).toContain("There are two.");

  const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  expect(history.events?.filter((event) => event.activityTaskScheduledEventAttributes?.activityType?.name === "runTool")).toHaveLength(2);

  expect((await getMessages(client, ref)).filter(({ content }) => content === correction)).toEqual([
    { role: "user", content: correction },
  ]);
  expect(events(await turn(ref.agent, ref.session, "follow up")).at(-1)).toEqual({ type: "turn.end", text: "There are two." });
  expect(corrections(recovery.doStreamCalls.at(-1)!)).toEqual([correction]);
});

test("a correction honors the agent's normal tool choice for that step", async () => {
  const before = recovery.doStreamCalls.length;
  expect(events(await turn("recovery", "directed", "weather in Paris", SCHEMA)).at(-1)).toEqual({
    type: "turn.end", text: "", data: { count: 2 },
  });
  expect(recovery.doStreamCalls.slice(before).map(({ toolChoice }) => toolChoice)).toEqual([
    { type: "auto" }, { type: "auto" }, { type: "tool", toolName: "get_count" }, { type: "auto" },
  ]);
});

test("ordinary tool steps do not count as corrections", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery", "bounded", "keep trying", SCHEMA));
  expect(outputs.filter((output) => output.type === "tool.result").map(({ tool }) => tool)).toEqual(["get_weather", "get_count"]);
  expect(outputs.at(-1)).toEqual(missingReply);
  expect(recovery.doStreamCalls.slice(before).map((call) => corrections(call).length)).toEqual([0, 1, 1, 2, 2]);
});

test("a correction shares the turn's model step budget", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery-budget", "budget", "weather in Paris", SCHEMA));
  expect(outputs.filter((output) => output.type === "tool.result").map(({ tool }) => tool)).toEqual(["get_weather", "get_count"]);
  expect(outputs.at(-1)).toEqual(missingReply);
  expect(recovery.doStreamCalls.slice(before).map((call) => corrections(call).length)).toEqual([0, 0, 1]);
});

test("an invalid reply gets tool feedback and only a validated reply settles the turn", async () => {
  const before = recovery.doStreamCalls.length;
  const outputs = events(await turn("recovery", "invalid", "invalid first correction", SCHEMA));
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "", data: { count: 2 } });
  const calls = recovery.doStreamCalls.slice(before);
  expect(calls.map((call) => corrections(call).length)).toEqual([0, 1, 1]);
  expect(calls.at(-1)?.prompt.at(-1)?.role).toBe("tool");
});

test("a length finish does not trigger a missing reply correction", async () => {
  const before = recovery.doStreamCalls.length;
  expect(events(await turn("recovery", "length", "truncated", SCHEMA)).at(-1)).toEqual(missingReply);
  const calls = recovery.doStreamCalls.slice(before);
  expect(calls).toHaveLength(3);
  expect(calls.map((call) => corrections(call).length)).toEqual([0, 0, 0]);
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
