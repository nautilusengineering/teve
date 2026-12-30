import type { Client } from "@temporalio/client";
import { ApplicationFailure, defaultPayloadConverter } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { DefaultLogger } from "@temporalio/worker";
import { decodePayloadWire } from "@temporalio/workflow-streams/workflow";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import { createModelActivities, type ModelCall, type ModelPart, type ModelResult } from "../src/model-activity.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish: ModelPart = { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage };
// The workflow's abort signal arrives as an empty object.
const options = { prompt: [], abortSignal: {} } as unknown as ModelCall;
const call = { modelId: "mock", options, streamingTopic: "model" };

function setup(model: MockLanguageModelV4, attempt = 1) {
  const published: { topic: string; part: unknown }[] = [];
  const client = {
    withAbortSignal: (_signal: AbortSignal, run: () => unknown) => run(),
    workflow: {
      getHandle: () => ({
        async signal(_name: string, batch: { items: { topic: string; data: string }[] }) {
          for (const { topic, data } of batch.items) {
            const bytes = defaultPayloadConverter.fromPayload<Uint8Array>(decodePayloadWire(data));
            published.push({ topic, part: JSON.parse(new TextDecoder().decode(bytes)) });
          }
        },
      }),
    },
  } as unknown as Client;
  const environment = new MockActivityEnvironment({ attempt }, { logger: new DefaultLogger("ERROR"), client });
  const activities = createModelActivities(new MockProviderV4({ languageModels: { mock: model } }));
  return { activities, environment, published };
}

const streaming = (...parts: ModelPart[]) =>
  new MockLanguageModelV4({ doStream: async () => ({ stream: convertArrayToReadableStream(parts) }) });

afterEach(() => {
  vi.useRealTimers();
});

test("a generated call gets the activity's cancellation signal", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({ content: [], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] }),
  });
  const { activities, environment } = setup(model);

  await environment.run(activities.invokeModel, { modelId: "mock", options });

  expect(model.doGenerateCalls[0]?.abortSignal).toBe(environment.context.cancellationSignal);
});

test("a streamed call publishes each part and returns the assembled result", async () => {
  const parts: ModelPart[] = [
    { type: "stream-start", warnings: [{ type: "other", message: "This model ignores temperature." }] },
    { type: "response-metadata", id: "response-1", modelId: "mock-2", timestamp: new Date(0) },
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: "Hello, " },
    { type: "text-delta", id: "a", delta: "world." },
    { type: "text-end", id: "a" },
    { type: "tool-input-start", id: "call-1", toolName: "get_weather" },
    { type: "tool-call", toolCallId: "call-1", toolName: "get_weather", input: '{"city":"Paris"}' },
    finish,
  ];
  const model = streaming(...parts);
  const { activities, environment, published } = setup(model);

  const result = await environment.run(activities.invokeModelStreaming, call);

  expect(model.doStreamCalls[0]?.abortSignal?.aborted).toBe(false);
  expect(result).toEqual({
    content: [
      { type: "text", text: "Hello, world.", providerMetadata: undefined },
      { type: "tool-call", toolCallId: "call-1", toolName: "get_weather", input: '{"city":"Paris"}' },
    ],
    finishReason: { unified: "stop", raw: undefined },
    usage,
    warnings: [{ type: "other", message: "This model ignores temperature." }],
    request: undefined,
    response: { id: "response-1", modelId: "mock-2", timestamp: new Date(0) },
  });
  expect(published).toEqual(parts.map((part) => ({ topic: "model", part: JSON.parse(JSON.stringify(part)) })));
});

test("a reasoning block keeps the metadata of each of its parts", async () => {
  const { activities, environment } = setup(
    streaming(
      { type: "reasoning-start", id: "signed", providerMetadata: { anthropic: { redactedData: "redacted" } } },
      { type: "reasoning-delta", id: "signed", delta: "Think. " },
      { type: "reasoning-delta", id: "signed", delta: "", providerMetadata: { anthropic: { signature: "signature" } } },
      { type: "reasoning-end", id: "signed" },
      { type: "reasoning-start", id: "ended" },
      { type: "reasoning-delta", id: "ended", delta: "Again." },
      { type: "reasoning-end", id: "ended", providerMetadata: { openai: { itemId: "item-1" } } },
      { type: "reasoning-start", id: "plain" },
      { type: "reasoning-end", id: "plain" },
      finish
    )
  );

  const result: ModelResult = await environment.run(activities.invokeModelStreaming, call);

  expect(result.content).toEqual([
    { type: "reasoning", text: "Think. ", providerMetadata: { anthropic: { redactedData: "redacted", signature: "signature" } } },
    { type: "reasoning", text: "Again.", providerMetadata: { openai: { itemId: "item-1" } } },
    { type: "reasoning", text: "", providerMetadata: undefined },
  ]);
});

test("a streamed call heartbeats while the provider has sent no part, and stops when the call ends", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const started = Promise.withResolvers<void>();
  const firstPart = Promise.withResolvers<void>();
  const model = new MockLanguageModelV4({
    doStream: async () => {
      started.resolve();
      await firstPart.promise;
      return { stream: convertArrayToReadableStream([finish]) };
    },
  });
  const { activities, environment } = setup(model);
  const heartbeats = vi.fn();
  environment.on("heartbeat", heartbeats);

  const running = environment.run(activities.invokeModelStreaming, call);
  await started.promise;
  expect(heartbeats).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4_000);
  expect(heartbeats).toHaveBeenCalledTimes(2);

  firstPart.resolve();
  await running;
  const sent = heartbeats.mock.calls.length;
  vi.advanceTimersByTime(4_000);
  expect(heartbeats).toHaveBeenCalledTimes(sent);
});

test("the heartbeats stop when the provider refuses the call", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const model = new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("The model is down.");
    },
  });
  const { activities, environment } = setup(model);
  const heartbeats = vi.fn();
  environment.on("heartbeat", heartbeats);

  await expect(environment.run(activities.invokeModelStreaming, call)).rejects.toThrow("The model is down.");
  vi.advanceTimersByTime(4_000);
  expect(heartbeats).not.toHaveBeenCalled();
});

test.each([
  [[{ type: "error", error: "overloaded" }, finish], "Model stream emitted an error part: overloaded"],
  [[{ type: "error", error: "overloaded" }], "Model stream emitted an error part and ended without a finish part: overloaded"],
] satisfies [ModelPart[], string][])("an error part fails the call so that Temporal retries it", async (parts, message) => {
  const { activities, environment, published } = setup(streaming(...parts));

  const failure = await environment.run(activities.invokeModelStreaming, call).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ApplicationFailure);
  expect(failure).toMatchObject({ message, nonRetryable: false });
  expect(published).toHaveLength(parts.length);
});

function pendingStream(attempt = 1) {
  vi.useFakeTimers();
  let controller!: ReadableStreamDefaultController<ModelPart>;
  const cancel = vi.fn();
  const stream = new ReadableStream<ModelPart>({
    start(source) {
      controller = source;
    },
    cancel,
  });
  const model = new MockLanguageModelV4({ doStream: async () => ({ stream }) });
  const { activities, environment, published } = setup(model, attempt);
  const running = environment.run(activities.invokeModelStreaming, call).catch((error: unknown) => error);
  return { controller, cancel, model, running, environment, published };
}

test("a stalled provider opening the stream gets one Temporal retry", async () => {
  vi.useFakeTimers();
  const model = new MockLanguageModelV4({ doStream: () => new Promise<never>(() => {}) });
  const { activities, environment } = setup(model);
  const running = environment.run(activities.invokeModelStreaming, call).catch((error: unknown) => error);

  await vi.advanceTimersByTimeAsync(239_999);
  expect(model.doStreamCalls[0]?.abortSignal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);

  expect(await running).toMatchObject({ type: "ModelStreamStalledError", nonRetryable: false });
  expect(model.doStreamCalls[0]?.abortSignal?.reason).toMatchObject({ name: "TimeoutError" });
  expect(environment.context.cancellationSignal.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("metadata and empty deltas do not postpone the first output deadline on the final attempt", async () => {
  const { controller, cancel, running, published } = pendingStream(2);
  await vi.advanceTimersByTimeAsync(120_000);
  controller.enqueue({ type: "stream-start", warnings: [] });
  controller.enqueue({ type: "response-metadata", id: "response" });
  controller.enqueue({ type: "text-start", id: "a" });
  controller.enqueue({ type: "text-delta", id: "a", delta: "" });
  await vi.advanceTimersByTimeAsync(119_999);
  expect(cancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);

  expect(await running).toMatchObject({ type: "ModelStreamStalledError", nonRetryable: true });
  expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
  expect(published[0]?.part).toEqual({ type: "restart" });
});

test("each output delta renews the six-minute deadline, but metadata does not", async () => {
  const { controller, cancel, running } = pendingStream();
  controller.enqueue({ type: "reasoning-delta", id: "r", delta: "Thinking" });
  await vi.advanceTimersByTimeAsync(239_000);
  controller.enqueue({ type: "text-delta", id: "a", delta: "Hi" });
  await vi.advanceTimersByTimeAsync(150_000);
  controller.enqueue({ type: "text-end", id: "a" });
  await vi.advanceTimersByTimeAsync(209_999);
  expect(cancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);

  expect(await running).toMatchObject({ type: "ModelStreamStalledError", nonRetryable: false });
  expect(cancel).toHaveBeenCalledTimes(1);
});

test("Temporal cancellation stops a silent stream without reporting a stall", async () => {
  const { model, environment, running, cancel } = pendingStream();
  await vi.advanceTimersByTimeAsync(2_000);
  environment.cancel();

  const reason = environment.context.cancellationSignal.reason;
  expect(await running).toBe(reason);
  expect(model.doStreamCalls[0]?.abortSignal?.reason).toBe(reason);
  expect(cancel).toHaveBeenCalledWith(reason);
  expect(vi.getTimerCount()).toBe(0);
});

test("finishing the stream clears its pending output deadline", async () => {
  const { controller, model, running } = pendingStream();
  controller.enqueue({ type: "tool-call", toolCallId: "1", toolName: "get_weather", input: "{}" });
  await vi.advanceTimersByTimeAsync(300_000);
  controller.enqueue(finish);
  controller.close();
  expect(await running).toMatchObject({ finishReason: finish.finishReason });
  await vi.advanceTimersByTimeAsync(360_000);
  expect(model.doStreamCalls[0]?.abortSignal?.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
