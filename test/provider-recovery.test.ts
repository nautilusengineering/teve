import { wrapLanguageModel } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { expect, test } from "vitest";
import type { ModelCall, ModelPart, ModelResult } from "../src/model-activity.js";
import { WEB_SEARCH_TOOL_ID } from "../src/tools/provider-tool-id.js";
import { providerToolMiddleware } from "../src/tools/provider-tools.js";

const done: ModelResult = {
  content: [{ type: "text", text: "Done" }],
  finishReason: { unified: "stop", raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
  warnings: [],
};
const image = { type: "file", mediaType: "image/png", data: { type: "data", data: "private" } } as const;
const pdf = { ...image, mediaType: "application/pdf", data: { type: "data", data: "document" } } as const;
const text = { type: "text", text: "Look here" } as const;
const prompt: ModelCall["prompt"] = [
  { role: "system", content: "Be helpful" },
  { role: "user", content: [text, image, pdf] },
  { role: "assistant", content: [{ type: "tool-call", toolCallId: "id", toolName: "lookup", input: {} }] },
  { role: "tool", content: [{
    type: "tool-result", toolCallId: "id", toolName: "lookup", output: { type: "content", value: [image, text] },
  }] },
];
const rejection = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const imageError = rejection("Could not process image: image exceeds 5 MB maximum", 413);
const capError = rejection("max_output_tokens must be less than or equal to 8,192", 422);
const searchError = { message: "Invalid encrypted_content in web_search_result block" };
const wrapped = (model: MockLanguageModelV4) => wrapLanguageModel({ model, middleware: providerToolMiddleware() });
const parts = (...values: ModelPart[]) => ({ stream: convertArrayToReadableStream(values) });
const delta = { type: "text-delta", id: "t", delta: "Hello" } as const;

test("generation strips rejected images from files and nested tool results without changing the original prompt", async () => {
  const backend = new MockLanguageModelV4({
    doGenerate: async () => {
      if (backend.doGenerateCalls.length === 1) throw new Error("gateway", { cause: imageError });
      return done;
    },
  });
  await wrapped(backend).doGenerate({ prompt });
  expect(backend.doGenerateCalls).toHaveLength(2);
  const omitted = { type: "text", text: expect.stringContaining("Omitted image") };
  expect(backend.doGenerateCalls[1]?.prompt).toEqual([
    prompt[0], { role: "user", content: [text, omitted, pdf] }, prompt[2],
    { role: "tool", content: [{
      type: "tool-result", toolCallId: "id", toolName: "lookup", output: { type: "content", value: [omitted, text] },
    }] },
  ]);
  expect(prompt[1]?.content).toEqual([text, image, pdf]);
});

test("early stream rejections compose without losing earlier repairs or publishing failed prefixes", async () => {
  const backend = new MockLanguageModelV4({
    provider: "gateway", modelId: "anthropic/claude-test",
    doStream: async () => {
      const error = [imageError, searchError, capError][backend.doStreamCalls.length - 1];
      if (!error) return parts(delta);
      return parts({ type: "text-start", id: "discard" }, { type: "error", error });
    },
  });
  const lookup = { type: "function", name: "lookup", inputSchema: { type: "object" } } as const;
  const call: ModelCall = {
    prompt: [...prompt, { role: "assistant", content: [
      { type: "tool-call", toolCallId: "s", toolName: "web_search", providerExecuted: true, input: {} },
      { type: "tool-result", toolCallId: "s", toolName: "web_search", output: { type: "json", value: "opaque" } },
    ] }],
    tools: [{ type: "provider", name: "web_search", id: WEB_SEARCH_TOOL_ID, args: { provider: "native" } }, lookup],
    toolChoice: { type: "tool", toolName: "web_search" },
    maxOutputTokens: 16384,
  };
  const model = wrapped(backend);
  const delivered = [];
  for await (const part of (await model.doStream(call)).stream) delivered.push(part);
  expect(delivered).toEqual([delta]);
  expect(backend.doStreamCalls.map((c) => c.maxOutputTokens)).toEqual([16384, 16384, 16384, 8192]);
  expect(backend.doStreamCalls[1]?.tools?.[0]).toMatchObject({ id: "anthropic.web_search_20250305" });
  const last = backend.doStreamCalls[3]!;
  expect(last.tools).toEqual([lookup]);
  expect(last.toolChoice).toEqual({ type: "auto" });
  expect(JSON.stringify(last.prompt)).not.toMatch(/private|opaque/);
  expect(last.prompt).toContainEqual(prompt[2]);
  await model.doStream(call);
  expect(backend.doStreamCalls[4]).toMatchObject({ maxOutputTokens: 16384, prompt: call.prompt });
});

test.each([imageError, capError, searchError])("a late provider rejection cannot repeat delivered content", async (error) => {
  const backend = new MockLanguageModelV4({ doStream: async () => parts(delta, { type: "error", error }) });
  const reader = (await wrapped(backend).doStream({ prompt, maxOutputTokens: 16384 })).stream.getReader();
  expect((await reader.read()).value).toEqual(delta);
  await expect(reader.read()).rejects.toMatchObject({ nonRetryable: true });
  expect(backend.doStreamCalls).toHaveLength(1);
});

test("a thrown stream failure after a tool call cannot reissue it", async () => {
  const tool = { type: "tool-call", toolName: "write", toolCallId: "id", input: "{}" } as const;
  const backend = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<ModelPart>({
        start(controller) { controller.enqueue(tool); },
        pull(controller) { controller.error(imageError); },
      }),
    }),
  });
  const reader = (await wrapped(backend).doStream({ prompt })).stream.getReader();
  expect((await reader.read()).value).toEqual(tool);
  await expect(reader.read()).rejects.toMatchObject({ nonRetryable: true });
  expect(backend.doStreamCalls).toHaveLength(1);
});

test.each([
  "max_tokens: 65536 > 16384 maximum allowed",
  "max_completion_tokens exceeds the maximum of 16,384",
])("a JSON response body with a smaller output cap is honored once", async (message) => {
  const backend = new MockLanguageModelV4({
    doGenerate: async () => {
      throw { statusCode: 400, responseBody: JSON.stringify({ error: { message } }) };
    },
  });
  await expect(wrapped(backend).doGenerate({ prompt, maxOutputTokens: 65536 })).rejects.toMatchObject({ nonRetryable: true });
  expect(backend.doGenerateCalls.map((c) => c.maxOutputTokens)).toEqual([65536, 16384]);
});

test.each([
  rejection("invalid_image", 403),
  Object.assign(rejection("invalid_image"), { cause: { statusCode: 401 } }),
  rejection("invalid_image: max_tokens must be at most 1024"),
  rejection("invalid_image", 503),
  rejection("max_tokens must be at most 512", 429),
  rejection("input length and max_tokens exceed context limit: 1024 + 4096 > 5000"),
  rejection("max_tokens must be a positive integer"),
  rejection("max_tokens must be at most 0"),
  rejection("max_tokens must be at most 16384"),
  rejection("tool type 'lookup' is not supported"),
  new Error("invalid_image"),
])("unrelated or unsafe rejections cannot change the request", async (error) => {
  const backend = new MockLanguageModelV4({ doGenerate: async () => { throw error; } });
  await expect(wrapped(backend).doGenerate({ prompt, maxOutputTokens: 16384 })).rejects.toBeDefined();
  expect(backend.doGenerateCalls).toHaveLength(1);
});

test.each([imageError, capError])("cannot retry with no corresponding request field", async (error) => {
  const backend = new MockLanguageModelV4({ doGenerate: async () => { throw error; } });
  await expect(wrapped(backend).doGenerate({ prompt: [] })).rejects.toMatchObject({ nonRetryable: true });
  expect(backend.doGenerateCalls).toHaveLength(1);
});

test("cancellation stops recovery", async () => {
  const abort = new AbortController();
  const backend = new MockLanguageModelV4({
    doStream: async () => {
      abort.abort();
      throw imageError;
    },
  });
  await expect(wrapped(backend).doStream({ prompt, abortSignal: abort.signal })).rejects.toBe(imageError);
  expect(backend.doStreamCalls).toHaveLength(1);
});

test("a failed search fallback preserves the provider's unrelated error for the activity retry policy", async () => {
  const backend = new MockLanguageModelV4({
    provider: "openai.responses", modelId: "gpt-5",
    doStream: async ({ tools }) => parts({
      type: "error",
      error: { message: tools?.length ? "Invalid value: 'web_search_call.action.sources'" : "The upstream request failed." },
    }),
  });
  await expect(wrapped(backend).doStream({
    prompt: [], tools: [{ type: "provider", name: "web_search", id: WEB_SEARCH_TOOL_ID, args: { provider: "native" } }],
  })).rejects.toThrow("The upstream request failed.");
  expect(backend.doStreamCalls).toHaveLength(2);
});

test("a repeated image rejection stops after one repair", async () => {
  const backend = new MockLanguageModelV4({ doStream: async () => parts({ type: "error", error: imageError }) });
  await expect(wrapped(backend).doStream({ prompt })).rejects.toMatchObject({ nonRetryable: true });
  expect(backend.doStreamCalls).toHaveLength(2);
});
