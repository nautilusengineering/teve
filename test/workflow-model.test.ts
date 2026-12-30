import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, expect, test, vi } from "vitest";
import type { ModelActivities, ModelCall, ModelPart, ModelResult } from "../src/model-activity.js";
import { activityModels } from "../src/workflow-model.js";

// `proxyActivities` schedules an activity only inside a workflow. Here it hands back these two functions.
const temporal = vi.hoisted(() => ({
  options: [] as unknown[],
  activities: { invokeModel: vi.fn(), invokeModelStreaming: vi.fn() } satisfies Record<keyof ModelActivities, unknown>,
}));
vi.mock("@temporalio/workflow", () => ({
  proxyActivities: (options: unknown) => {
    temporal.options.push(options);
    return temporal.activities;
  },
}));

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const options: ModelCall = { prompt: [] };

async function read(stream: ReadableStream<ModelPart>): Promise<ModelPart[]> {
  const parts: ModelPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

beforeEach(() => {
  temporal.options.length = 0;
  temporal.activities.invokeModel.mockReset();
  temporal.activities.invokeModelStreaming.mockReset();
});

test("a model calls its activities with the activity options and no topic", () => {
  const models = activityModels({ streamingTopic: "model", startToCloseTimeout: "10 minutes", retry: { maximumAttempts: 3 } });

  expect(temporal.options).toEqual([{ startToCloseTimeout: "10 minutes", retry: { maximumAttempts: 3 } }]);
  expect(models.languageModel("mock")).toMatchObject({ specificationVersion: "v4", provider: "temporal", modelId: "mock" });
});

test.each(["generate", "stream"] as const)("a %s call records its usage once", async (kind) => {
  const result: ModelResult = { content: [{ type: "text", text: "Hello." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
  temporal.activities.invokeModel.mockResolvedValue(result);
  temporal.activities.invokeModelStreaming.mockResolvedValue(result);
  const recorded = vi.fn();
  const model = activityModels({ streamingTopic: "model", startToCloseTimeout: "10 minutes" }, recorded).languageModel("mock");
  if (kind === "generate") await model.doGenerate(options);
  else await read((await model.doStream(options)).stream);
  expect(recorded.mock.calls).toEqual([[{ inputTokens: 3, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }]]);
});

test("a streamed call runs in `invokeModelStreaming` and replays the finished content", async () => {
  const result: ModelResult = {
    content: [
      { type: "reasoning", text: "Think.", providerMetadata: { anthropic: { signature: "signature" } } },
      { type: "reasoning", text: "Again." },
      { type: "text", text: "Hello." },
      { type: "tool-call", toolCallId: "call-1", toolName: "get_weather", input: '{"city":"Paris"}' },
    ],
    finishReason: { unified: "tool-calls", raw: undefined },
    usage,
    warnings: [{ type: "other", message: "This model ignores temperature." }],
    request: { body: "sent" },
    response: { headers: { "x-request-id": "request-1" } },
  };
  temporal.activities.invokeModelStreaming.mockResolvedValue(result);

  const streamed = await activityModels({ streamingTopic: "model", startToCloseTimeout: "10 minutes" })
    .languageModel("mock")
    .doStream(options);

  expect(temporal.activities.invokeModelStreaming.mock.calls).toEqual([[{ modelId: "mock", options, streamingTopic: "model" }]]);
  expect(streamed.request).toEqual({ body: "sent" });
  expect(streamed.response).toEqual({ headers: { "x-request-id": "request-1" } });
  expect(await read(streamed.stream)).toEqual([
    { type: "stream-start", warnings: result.warnings },
    { type: "reasoning-start", id: "part-0" },
    { type: "reasoning-delta", id: "part-0", delta: "Think." },
    { type: "reasoning-end", id: "part-0", providerMetadata: { anthropic: { signature: "signature" } } },
    { type: "reasoning-start", id: "part-1" },
    { type: "reasoning-delta", id: "part-1", delta: "Again." },
    { type: "reasoning-end", id: "part-1" },
    { type: "text-start", id: "part-2" },
    { type: "text-delta", id: "part-2", delta: "Hello." },
    { type: "text-end", id: "part-2" },
    { type: "tool-call", toolCallId: "call-1", toolName: "get_weather", input: '{"city":"Paris"}' },
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
  ]);
});

test("a model with no topic refuses to stream", async () => {
  const model = activityModels({ startToCloseTimeout: "2 minutes" }).languageModel("mock");

  const failure = await Promise.resolve(model.doStream(options)).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ApplicationFailure);
  expect(failure).toMatchObject({ nonRetryable: true, message: expect.stringContaining("streamingTopic") });
  expect(temporal.activities.invokeModelStreaming).not.toHaveBeenCalled();
});

test("a generated call runs in `invokeModel` and gets its timestamp back as a date", async () => {
  const generated = (timestamp: unknown) => ({
    content: [{ type: "text", text: "Hello." }],
    finishReason: { unified: "stop", raw: undefined },
    usage,
    warnings: [],
    response: { id: "response-1", timestamp },
  });
  const model = activityModels({ startToCloseTimeout: "2 minutes" }).languageModel("mock");

  temporal.activities.invokeModel.mockResolvedValueOnce(generated("2026-01-02T03:04:05.000Z"));
  expect((await model.doGenerate(options)).response?.timestamp).toEqual(new Date("2026-01-02T03:04:05.000Z"));
  expect(temporal.activities.invokeModel.mock.calls).toEqual([[{ modelId: "mock", options }]]);

  temporal.activities.invokeModel.mockResolvedValueOnce(generated("not a date"));
  expect((await model.doGenerate(options)).response?.timestamp).toBe("not a date");
});

test("a generated call with no result fails as a call that Temporal does not retry", async () => {
  temporal.activities.invokeModel.mockResolvedValueOnce(null);
  const model = activityModels({ startToCloseTimeout: "2 minutes" }).languageModel("mock");

  const failure = await Promise.resolve(model.doGenerate(options)).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ApplicationFailure);
  expect(failure).toMatchObject({ nonRetryable: true });
});

test("the workflow passes the verified caller separately from model options on both paths", async () => {
  const caller = { principalType: "user", principalId: "person", authenticator: "test", attributes: { tenant: "one" } };
  const model = activityModels({ streamingTopic: "model", startToCloseTimeout: "2 minutes" }).languageModel("mock", undefined, undefined, undefined, Object.assign({ extra: "not-forwarded" }, caller));
  const result = { content: [], finishReason: { unified: "stop" }, usage, warnings: [] };
  temporal.activities.invokeModel.mockResolvedValue(result);
  temporal.activities.invokeModelStreaming.mockResolvedValue(result);
  await model.doGenerate(options);
  await model.doStream(options);
  expect(temporal.activities.invokeModel).toHaveBeenCalledWith({ modelId: "mock", options, caller });
  expect(temporal.activities.invokeModelStreaming).toHaveBeenCalledWith({ modelId: "mock", options, caller, streamingTopic: "model" });
});
