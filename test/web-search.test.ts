import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { wrapLanguageModel } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { answerQuestion, getMessages, sendMessage, type SessionOutput, sessionWorkflowId, streamTurn } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { WEB_SEARCH_TOOL_ID } from "../src/tools/provider-tool-id.js";
import { providerToolMiddleware } from "../src/tools/provider-tools.js";
import type { WebSearchToolInput } from "../src/tools/web_search.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

type Options = Parameters<MockLanguageModelV4["doStream"]>[0];
type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

const source = { type: "source", sourceType: "url", id: "source-1", url: "https://example.com/", title: "Example" } as const;
const searchResult = { results: [{ title: "Example", url: source.url }] };
const finish: Part = {
  type: "finish",
  finishReason: { unified: "stop", raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
};

const reply = (text: string): Part[] => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  finish,
];

const parts = (...parts: Part[]) => ({ stream: convertArrayToReadableStream<Part>(parts) });
const streamStart: Part = { type: "stream-start", warnings: [] };
const searchConfig = (selection: WebSearchToolInput): Options => ({
  prompt: [{ role: "user", content: [{ type: "text", text: "Search" }] }],
  tools: [{ type: "provider", name: "web_search", id: WEB_SEARCH_TOOL_ID, args: { ...selection } }],
});

test.each([
  ["gateway", "anthropic/claude-test", { provider: "parallel" }, "gateway.parallel_search"],
  ["gateway", "anthropic/claude-test", { provider: "exa" }, "gateway.exa_search"],
  ["gateway", "anthropic/claude-test", { provider: "browserbase" }, "gateway.browserbase_search"],
  ["gateway", "anthropic/claude-test", { provider: "tako" }, "gateway.tako_search"],
  ["gateway", "openai/gpt-5", { provider: "native", fallback: "parallel" }, "openai.web_search"],
  ["gateway", "google/gemini-flash-latest", { provider: "native" }, "google.google_search"],
  ["gateway", "google/gemini-3-pro", { provider: "native" }, "google.google_search"],
  ["gateway", "google/gemini-2.5-flash", { provider: "native", fallback: "exa" }, "gateway.exa_search"],
  ["gateway", "other/example", { provider: "native" }, undefined],
  ["openai.responses", "gpt-5", { provider: "parallel" }, "openai.web_search"],
  ["openai.chat", "gpt-5", { provider: "parallel" }, undefined],
  ["anthropic.messages", "claude-test", { provider: "exa" }, "anthropic.web_search_20250305"],
  ["google.generative-ai", "gemini-3.1-pro", { provider: "exa" }, "google.google_search"],
  ["google.generative-ai", "gemini-2.5-flash", { provider: "exa" }, undefined],
  ["custom", "gemini-3-pro", { provider: "native", fallback: "exa" }, undefined],
] as const)("%s %s selects the provider tool for %j", async (provider, modelId, selection, id) => {
  const backend = new MockLanguageModelV4({ provider, modelId, doStream: async () => parts(...reply("done")) });
  const model = wrapLanguageModel({ model: backend, middleware: providerToolMiddleware() });
  await model.doStream(searchConfig(selection));
  expect(backend.doStreamCalls[0]?.tools).toEqual(
    id === undefined ? [] : [expect.objectContaining({ type: "provider", name: "web_search", id })]
  );
});

let restartDelays = 0;
const rejection = "tools.0: Input tag 'web_search_20250305' found using 'type' does not match any expected tags";
const backend = new MockLanguageModelV4({
  provider: "gateway",
  modelId: "anthropic/claude-test",
  doStream: async (options) => {
    const hasSearch = options.tools?.some((tool) => tool.type === "provider" && tool.id === "anthropic.web_search_20250305");
    const user = JSON.stringify(options.prompt.at(-1));
    const history = JSON.stringify(options.prompt);
    if (user.includes("restart between attempts")) {
      if (hasSearch) return parts({ type: "error", error: { message: rejection } });
      if (restartDelays++ === 0) {
        throw Object.assign(new Error("rate limited"), { statusCode: 429, responseHeaders: { "Retry-After": "5" } });
      }
      return parts(...reply("Recovered on a replacement worker."));
    }
    if (history.includes("cap then length") || user.includes("verify learned cap")) {
      if ((options.maxOutputTokens ?? 0) > 8192) {
        throw Object.assign(new Error("max_output_tokens must be less than or equal to 8192"), { statusCode: 400 });
      }
      if (user.includes("cap then length")) {
        return parts(...reply("Part ").slice(0, -1), { ...finish, finishReason: { unified: "length", raw: undefined } });
      }
      return parts(...reply("two."));
    }
    if (user.includes("ask with source")) {
      return parts(
        streamStart,
        { type: "tool-call", toolName: "ask_question", toolCallId: "ask-1", input: '{"question":"Continue?"}' },
        { ...finish, finishReason: { unified: "tool-calls", raw: undefined } },
      );
    }
    if (options.prompt.some((message) => message.role === "tool") &&
        JSON.stringify(options.prompt).includes("ask with source")) {
      return parts(streamStart, source, ...reply("Answered."));
    }
    if (user.includes("late")) {
      return parts(
        streamStart,
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "Issued before rejection." },
        { type: "error", error: { message: rejection } },
      );
    }
    if (user.includes("reject")) {
      return hasSearch
        ? parts(streamStart, { type: "text-start", id: "discarded" }, { type: "error", error: { message: rejection } })
        : user.includes("twice")
          ? parts(streamStart, { type: "error", error: { message: "The upstream request failed.", statusCode: 503 } })
          : parts(streamStart, ...reply("Search unavailable."));
    }
    return parts(
      streamStart,
      { type: "tool-call", toolName: "web_search", toolCallId: "search-1", input: '{"query":"example"}', providerExecuted: true },
      { type: "tool-result", toolName: "web_search", toolCallId: "search-1", result: searchResult },
      source,
      ...reply("Here is a result."),
    );
  },
});

let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let registry: AgentRegistry;

async function startWorker() {
  worker = await createTeveWorker({
    root, registry, connection: environment.nativeConnection,
    provider: new MockProviderV4({ languageModels: { mock: backend } }),
  });
  running = worker.run();
}

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  const dir = path.join(root, "agents/echo/tools");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "web_search.ts"), `
    import { webSearch } from "@nautilusengineering/teve/tools/web_search";
    export default webSearch({ provider: "native" });
  `);
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `
    import { defineAgent, defineDynamic } from "@nautilusengineering/teve";
    export default defineAgent({
      dynamicDefinitions: "turn",
      model: defineDynamic(() => ({ model: "mock", maxOutputTokens: 16384 })),
    });
  `);
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli && { executable: { type: "existing-path", path: cli } }),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=75"],
    },
  });
  client = environment.client;
  await startWorker();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const outputs: T[] = [];
  for await (const output of stream) outputs.push(output);
  return outputs;
}

test("provider search preserves tool results and streamed sources without dispatching a local tool", async () => {
  const ref = { agent: "echo", session: "provider-search" };
  const outputs = await collect(sendMessage(client, { ...ref, text: "find example", includeSources: true }));
  expect(outputs).toContainEqual(source);
  expect(await collect(streamTurn(client, ref, 0, undefined, { includeSources: true }))).toContainEqual(source);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Here is a result." });
  expect(outputs.some(({ type }) => type === "tool.call" || type === "tool.result" || type === "tool.error")).toBe(false);
  const messages = await getMessages(client, ref);
  expect(JSON.stringify(messages)).toContain('"toolName":"web_search"');
  expect(JSON.stringify(messages)).toContain(JSON.stringify(searchResult));
  const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  expect(history.events?.map((event) => event.activityTaskScheduledEventAttributes?.activityType?.name))
    .not.toContain("runTool");
});

const search = (session: string, text: string): Promise<SessionOutput[]> =>
  collect(sendMessage(client, { agent: "echo", session, text }));

test("sendMessage omits provider sources by default", async () => {
  const outputs = await search("default-provider-search", "find example");
  expect(outputs).not.toContainEqual(source);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Here is a result." });
});

test.each([undefined, true] as const)("answerQuestion with includeSources=%s", async (includeSources) => {
  const ref = { agent: "waiter", session: `answer-source-${includeSources}` };
  const asked = (await collect(sendMessage(client, { ...ref, text: "ask with source" }))).at(-1);
  if (asked?.type !== "question.asked") throw new Error("The question did not open.");
  const outputs = await collect(answerQuestion(client, { ...ref, callId: asked.callId, answer: "Yes", includeSources }));
  const sources = outputs.filter((output) => output.type === "source");
  expect(sources).toEqual(includeSources ? [source] : []);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Answered." });
});

test("an early rejection is retried without search before any user output", async () => {
  const before = backend.doStreamCalls.length;
  const outputs = await search("provider-retry", "reject search");
  expect(outputs.filter(({ type }) => type === "text.delta")).toEqual([{ type: "text.delta", text: "Search unavailable." }]);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Search unavailable." });
  const calls = backend.doStreamCalls.slice(before);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.tools?.[0]).toMatchObject({ id: "anthropic.web_search_20250305" });
  expect(calls[1]?.tools).toEqual([]);
});

test("a late rejection fails the turn without repeating streamed text", async () => {
  const before = backend.doStreamCalls.length;
  const outputs = await search("provider-late-rejection", "late search failure");
  expect(outputs.filter(({ type }) => type === "text.delta")).toEqual([
    { type: "text.delta", text: "Issued before rejection." },
  ]);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.error" });
  expect(backend.doStreamCalls.slice(before)).toHaveLength(1);
});

test("a failed fallback keeps normal activity retries and the provider error", async () => {
  const before = backend.doStreamCalls.length;
  const outputs = await search("provider-fallback-error", "reject twice");
  expect(outputs.at(-1)).toMatchObject({
    type: "turn.error", message: "The upstream request failed.",
  });
  const calls = backend.doStreamCalls.slice(before);
  expect(calls.map(({ tools }) => tools?.length)).toEqual([1, 0, 0, 0, 0, 0]);
});

test("an explicit provider selector fails to load on the Claude Code harness", async () => {
  const original = path.join(root, "agents/echo/agent.ts");
  writeFileSync(original, 'export default { model: "mock", harness: "claude-code" };');
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([
    expect.stringContaining("provider-managed web_search is unavailable on the Claude Code harness"),
  ]);
});

test("an unsupported tool is rejected once and stays disabled after Continue-As-New", async () => {
  const session = "learned-search";
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "echo", session }));
  const before = backend.doStreamCalls.length;
  await search(session, "reject search first");
  const firstRun = (await handle.describe()).runId;
  await search(session, "reject search second");
  for (let i = 0; i < 8 && (await handle.describe()).runId === firstRun; i++) {
    await search(session, `reject search before rotation ${i}`);
  }
  expect((await handle.describe()).runId).not.toBe(firstRun);
  const prior = backend.doStreamCalls.length;
  const outputs = await search(session, "reject search after rotation");
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Search unavailable." });
  expect(backend.doStreamCalls).toHaveLength(prior + 1);
  expect(backend.doStreamCalls.slice(before).map(({ tools }) => tools?.length)).toEqual([
    1, ...Array(prior - before).fill(0),
  ]);
});

test("a learned output cap survives visible length continuation and the next turn", async () => {
  const session = "learned-output-cap";
  const before = backend.doStreamCalls.length;
  const initial = await search(session, "cap then length");
  expect(initial.at(-1)).toEqual({ type: "turn.end", text: "Part two." });
  const next = await search(session, "verify learned cap");
  expect(next.at(-1)).toEqual({ type: "turn.end", text: "two." });
  expect(backend.doStreamCalls.slice(before).map((call) => call.maxOutputTokens)).toEqual([16384, 8192, 8192, 8192]);
});

test("a replacement worker resumes the counted retry after Retry-After", async () => {
  const session = "restart-after-rate-limit";
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "echo", session }));
  const before = backend.doStreamCalls.length;
  const turn = search(session, "restart between attempts");
  await expect.poll(async () => {
    const description = await handle.describe().catch(() => undefined);
    return description?.raw.pendingActivities?.find((activity) =>
      activity.activityType?.name === "invokeModelStreaming")?.lastFailure?.message;
  }, { timeout: 4_000 }).toBe("rate limited");
  expect(backend.doStreamCalls).toHaveLength(before + 2);
  worker.shutdown();
  await running;
  await startWorker();
  expect((await turn).at(-1)).toEqual({ type: "turn.end", text: "Recovered on a replacement worker." });
  expect(backend.doStreamCalls.slice(before).map(({ tools }) => tools?.length)).toEqual([1, 0, 0]);
});
