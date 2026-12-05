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

const rejection = "tools.0: Input tag 'web_search_20250305' found using 'type' does not match any expected tags";
const backend = new MockLanguageModelV4({
  provider: "gateway",
  modelId: "anthropic/claude-test",
  doStream: async (options) => {
    const hasSearch = options.tools?.some((tool) => tool.type === "provider" && tool.id === "anthropic.web_search_20250305");
    const user = JSON.stringify(options.prompt.at(-1));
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
          ? parts(streamStart, { type: "error", error: { message: "The upstream request failed." } })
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

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  const dir = path.join(root, "agents/echo/tools");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "web_search.ts"), `
    import { webSearch } from "@nautilusengineering/teve/tools/web_search";
    export default webSearch({ provider: "native" });
  `);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({
    root, registry, connection: environment.nativeConnection,
    provider: new MockProviderV4({ languageModels: { mock: backend } }),
  });
  running = worker.run();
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
  expect(backend.doStreamCalls.slice(before)).toHaveLength(6);
});

test("an explicit provider selector fails to load on the Claude Code harness", async () => {
  const original = path.join(root, "agents/echo/agent.ts");
  writeFileSync(original, 'export default { model: "mock", harness: "claude-code" };');
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([
    expect.stringContaining("provider-managed web_search is unavailable on the Claude Code harness"),
  ]);
});
