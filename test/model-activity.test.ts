import { ApplicationFailure } from "@temporalio/common";
import { wrapLanguageModel } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import { modelHeartbeatDetails, type ModelCall, type ModelPart, type ModelResult } from "../src/model-activity.js";
import { defineModel, isDefinedModel, modelSignInName, type DefinedModel } from "../src/model-credentials.js";
import { callCredentialedModel, type CredentialedModelAttempt, type CredentialedModelCall } from "../src/credentialed-model-activity.js";
import { modelRetryDelay } from "../src/model-retry.js";
import { MODEL_RESTART } from "../src/types.js";
import { setupModelActivity as setup } from "./model-activity-harness.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish: ModelPart = { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage };
// The workflow's abort signal arrives as an empty object.
const options = { prompt: [], abortSignal: {} } as unknown as ModelCall;
const call = { modelId: "mock", options, streamingTopic: "model" };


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
      throw Object.assign(new Error("The model is down."), { statusCode: 503 });
    },
  });
  const { activities, environment } = setup(model);
  const heartbeats = vi.fn();
  environment.on("heartbeat", heartbeats);

  await expect(environment.run(activities.invokeModelStreaming, call)).rejects.toThrow("The model is down.");
  expect(heartbeats).toHaveBeenCalledWith({
    attempt: 2, state: { calls: 1, emptyRetries: 0, transientRetries: 1 },
  });
  vi.advanceTimersByTime(4_000);
  expect(heartbeats).toHaveBeenCalledTimes(1);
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

test("only a root session can intentionally stop without an answer", async () => {
  const parts: ModelPart[] = [
    { type: "text-delta", id: "blank", delta: "  " },
    { type: "text-end", id: "blank" },
    finish,
  ];
  const { activities, environment } = setup(streaming(...parts));
  await expect(environment.run(activities.invokeModelStreaming, call)).resolves.toMatchObject({ finishReason: finish.finishReason });
  await expect(environment.run(activities.invokeModelStreaming, { ...call, allowEmptyStop: false }))
    .rejects.toMatchObject({ type: "EmptyModelResponse", nonRetryable: false });
});

test.each([
  { parts: [] },
  { parts: [{ type: "text-delta", id: "a", delta: "Partial" }, { type: "text-end", id: "a" }] },
] satisfies { parts: ModelPart[] }[])("a clean EOF without a finish part fails the activity ($parts)", async ({ parts }) => {
  const { activities, environment } = setup(streaming(...parts));
  const heartbeat = vi.fn();
  environment.on("heartbeat", heartbeat);
  await expect(environment.run(activities.invokeModelStreaming, call))
    .rejects.toMatchObject({ type: "EmptyModelResponse", nonRetryable: false, message: expect.stringContaining("without a finish") });
  expect(heartbeat).toHaveBeenLastCalledWith({
    attempt: 2, state: {
      calls: 1, emptyRetries: 1, transientRetries: 0, nudge: { reason: "empty" },
      ...(parts.length > 0 && { sawOutput: true }),
    },
  });
});

test("a second consecutive empty length response stops after one low-reasoning retry", async () => {
  const model = streaming(
    { type: "reasoning-delta", id: "r", delta: "Private analysis" },
    { type: "reasoning-end", id: "r" },
    { ...finish, finishReason: { unified: "length", raw: undefined } }
  );
  const { activities, environment, published } = setup(model, { attempt: 2, heartbeatDetails: { attempt: 2, state: { calls: 1, emptyRetries: 1, transientRetries: 0, nudge: { reason: "length" } } } });
  const prompt: ModelCall["prompt"] = [{ role: "user", content: [{ type: "text", text: "Start" }] }];
  await expect(environment.run(activities.invokeModelStreaming, { ...call, options: { prompt } }))
    .rejects.toMatchObject({ type: "EmptyModelResponse", nonRetryable: true });
  expect(published[0]?.part).toEqual({ type: "restart" });
  expect(model.doStreamCalls[0]).toMatchObject({
    reasoning: "low",
    prompt: [prompt[0], { role: "user", content: [{ type: "text", text: expect.stringContaining("Do not repeat writes") }] }],
  });
  expect(prompt).toHaveLength(1);
});

test("a completed tool call is usable even without text, but a missing finish after provider execution is unsafe to retry", async () => {
  const tool: ModelPart = { type: "tool-call", toolName: "write", toolCallId: "call", input: "{}" };
  const local = setup(streaming(tool, { ...finish, finishReason: { unified: "tool-calls", raw: undefined } }));
  await expect(local.environment.run(local.activities.invokeModelStreaming, { ...call, allowEmptyStop: false }))
    .resolves.toMatchObject({ content: [tool] });
  const remote = setup(streaming({ ...tool, providerExecuted: true }));
  await expect(remote.environment.run(remote.activities.invokeModelStreaming, call))
    .rejects.toMatchObject({ type: "IncompleteProviderTool", nonRetryable: true });
});

test("an empty retry keeps the provider tool exchange intact and the nudge out of history", async () => {
  const prompt: ModelCall["prompt"] = [
    { role: "assistant", content: [
      { type: "tool-call", toolCallId: "search", toolName: "search", input: {}, providerExecuted: true },
      { type: "tool-call", toolCallId: "local", toolName: "read", input: {} },
    ] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "local", toolName: "read", output: { type: "text", value: "Done" } }] },
  ];
  const model = streaming({ type: "text-delta", id: "a", delta: "Recovered" }, { type: "text-end", id: "a" }, finish);
  const { activities, environment } = setup(model, { attempt: 2, heartbeatDetails: { attempt: 2, state: { calls: 1, emptyRetries: 1, transientRetries: 0, nudge: { reason: "empty" } } } });
  const result: ModelResult = await environment.run(activities.invokeModelStreaming, { ...call, options: { prompt }, allowEmptyStop: false });
  expect(model.doStreamCalls[0]?.prompt).toEqual([{ role: "system", content: expect.stringContaining("Do not repeat writes") }, ...prompt]);
  expect(result.content).toEqual([{ type: "text", text: "Recovered" }]);
  expect(prompt).toHaveLength(2);
});

test.each([
  {
    failures: ["empty", "transient", "empty", "transient", "empty", "empty"],
    terminal: "EmptyModelResponse",
  },
  {
    failures: ["empty", "transient", "transient", "empty", "transient", "transient", "transient"],
    terminal: "Error",
  },
  {
    failures: ["length", "transient", "length"],
    terminal: "EmptyModelResponse",
  },
  {
    failures: ["length", "empty", "length", "empty"],
    terminal: "EmptyModelResponse",
  },
])("retry allowance exhausts after $failures", async ({ failures, terminal }) => {
  let heartbeatDetails: unknown;
  let previousNudge: ModelCall["prompt"] | undefined;
  for (const [index, failure] of failures.entries()) {
    const model = failure === "transient"
      ? streaming({ type: "error", error: "Temporarily unavailable" })
      : failure === "length" ? streaming({ ...finish, finishReason: { unified: "length", raw: undefined } }) : streaming();
    const { activities, environment } = setup(model, { attempt: index + 1, heartbeatDetails });
    environment.on("heartbeat", (details) => { heartbeatDetails = details; });
    const exhausted = index === failures.length - 1;
    await expect(environment.run(activities.invokeModelStreaming, call)).rejects.toMatchObject({
      nonRetryable: exhausted,
      ...(exhausted && { type: terminal }),
    });
    if (previousNudge !== undefined) expect(model.doStreamCalls[0]?.prompt).toEqual(previousNudge);
    previousNudge = failure === "transient" ? model.doStreamCalls[0]?.prompt : undefined;
  }
});

test("the length retry names the unfinished tool without adding its partial input or reasoning to the request", async () => {
  const model = streaming(
    { type: "reasoning-delta", id: "r", delta: "PRIVATE_REASONING" },
    { type: "reasoning-end", id: "r" },
    { type: "tool-input-start", id: "call", toolName: "write_file" },
    { type: "tool-input-delta", id: "call", delta: "PRIVATE_PARTIAL_INPUT" },
    { type: "tool-input-end", id: "call" },
    { ...finish, finishReason: { unified: "length", raw: undefined } },
  );
  const first = setup(model);
  const heartbeat = vi.fn();
  first.environment.on("heartbeat", heartbeat);
  const tools: NonNullable<ModelCall["tools"]> = [
    { type: "function", name: "write_file", inputSchema: { type: "object" } },
  ];
  const args = { ...call, options: { ...options, tools } };
  await expect(first.environment.run(first.activities.invokeModelStreaming, args))
    .rejects.toMatchObject({ type: "EmptyModelResponse", nonRetryable: false });

  const recovered = new MockLanguageModelV4({
    doStream: async ({ prompt }) => ({
      stream: convertArrayToReadableStream([finish]),
      request: { body: JSON.stringify(prompt) },
    }),
  });
  const retry = setup(recovered, { attempt: 2, heartbeatDetails: heartbeat.mock.lastCall?.[0] });
  const result = await retry.environment.run(retry.activities.invokeModelStreaming, args);
  const retriedOptions = recovered.doStreamCalls[0];
  const nudge = JSON.stringify(retriedOptions?.prompt);
  expect(retriedOptions?.reasoning).toBe("low");
  expect(nudge).toContain("tool call (write_file)");
  expect(nudge).toContain("smaller modular files");
  expect(nudge).not.toContain("PRIVATE");
  expect(JSON.stringify(heartbeat.mock.lastCall)).not.toContain("PRIVATE");
  expect(JSON.stringify(result)).not.toContain("smaller modular files");
  expect(JSON.stringify(retry.published)).not.toContain("smaller modular files");
});

function pendingStream(heartbeatDetails?: unknown) {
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
  const { activities, environment, published } = setup(model, heartbeatDetails === undefined ? {} : { attempt: 2, heartbeatDetails });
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
  const { controller, cancel, running, published } = pendingStream({
    attempt: 2, state: { calls: 1, emptyRetries: 0, transientRetries: 1, stallRetried: true },
  });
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

test("a stall and a rate limit share transient allowance and a provider retry delay survives a worker replacement", async () => {
  vi.useFakeTimers();
  const stalled = new MockLanguageModelV4({ doStream: () => new Promise<never>(() => {}) });
  const first = setup(stalled);
  let checkpoint: unknown;
  first.environment.on("heartbeat", (value) => { checkpoint = value; });
  const failed = first.environment.run(first.activities.invokeModelStreaming, call).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(240_000);
  expect(await failed).toMatchObject({ type: "ModelStreamStalledError", nonRetryable: false });
  expect(stalled.doStreamCalls).toHaveLength(1);

  const limited = new MockLanguageModelV4({
    doStream: async () => {
      throw Object.assign(new Error("rate limit"), { statusCode: 429, responseHeaders: { "Retry-After": "120" } });
    },
  });
  const second = setup(limited, { attempt: 2, heartbeatDetails: checkpoint });
  second.environment.on("heartbeat", (value) => { checkpoint = value; });
  await expect(second.environment.run(second.activities.invokeModelStreaming, call))
    .rejects.toMatchObject({ nonRetryable: false, nextRetryDelay: 30_000 });
  expect(limited.doStreamCalls).toHaveLength(1);

  const recovered = streaming(finish);
  const replacement = setup(recovered, { attempt: 3, heartbeatDetails: checkpoint });
  await expect(replacement.environment.run(replacement.activities.invokeModelStreaming, call)).resolves.toMatchObject({
    finishReason: finish.finishReason,
  });
  expect(recovered.doStreamCalls).toHaveLength(1);
});

test("an attempt that ended without a report is retried as one transient failure", async () => {
  const model = streaming(finish);
  const afterRestart = setup(model, { attempt: 2 });
  await expect(afterRestart.environment.run(afterRestart.activities.invokeModelStreaming, call))
    .resolves.toMatchObject({ finishReason: finish.finishReason });
  expect(afterRestart.published[0]?.part).toEqual({ type: "restart" });

  const entered = { calls: 3, emptyRetries: 0, transientRetries: 3 };
  const heartbeats = vi.fn();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const held = Promise.withResolvers<void>();
  const slow = new MockLanguageModelV4({
    doStream: async () => {
      await held.promise;
      return { stream: convertArrayToReadableStream([finish]) };
    },
  });
  const waiting = setup(slow, { attempt: 5, heartbeatDetails: { attempt: 4, state: entered } });
  waiting.environment.on("heartbeat", heartbeats);
  const running = waiting.environment.run(waiting.activities.invokeModelStreaming, call);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(heartbeats).toHaveBeenLastCalledWith({ attempt: 5, state: { ...entered, calls: 4, transientRetries: 4 } });
  held.resolve();
  await running;

  const spent = setup(model, { attempt: 6, heartbeatDetails: heartbeats.mock.lastCall?.[0] });
  await expect(spent.environment.run(spent.activities.invokeModelStreaming, call))
    .rejects.toMatchObject({ type: "UnconfirmedModelAttempt", nonRetryable: true });
  const afterTool = setup(model, { attempt: 2, heartbeatDetails: { attempt: 1, providerTool: true } });
  await expect(afterTool.environment.run(afterTool.activities.invokeModelStreaming, call))
    .rejects.toMatchObject({ type: "UnconfirmedModelAttempt", nonRetryable: true });
  expect(model.doStreamCalls).toHaveLength(1);
});

test("a heartbeat around the model call reports the current attempt, so a retry never repeats a provider tool", async () => {
  const held = Promise.withResolvers<void>();
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<ModelPart>({
        async start(controller) {
          controller.enqueue({ type: "tool-call", toolCallId: "search", toolName: "web_search", input: "{}", providerExecuted: true });
          await held.promise;
          controller.enqueue(finish);
          controller.close();
        },
      }),
    }),
  });
  const previous = { attempt: 2, state: { calls: 1, emptyRetries: 0, transientRetries: 1 } };
  const { activities, environment } = setup(model, { attempt: 2, heartbeatDetails: previous });
  await environment.run(async () => {
    expect(modelHeartbeatDetails()).toEqual(previous);
    const running = activities.invokeModelStreaming(call);
    await expect.poll(() => modelHeartbeatDetails()).toEqual({ ...previous, providerTool: true });
    held.resolve();
    await running;
  });
});

test("Retry-After supports seconds, milliseconds, and HTTP dates with Eve's upper bound", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T12:00:00.000Z"));
  expect(modelRetryDelay({ responseHeaders: { "Retry-After": "7" } }, 1)).toBe(7000);
  expect(modelRetryDelay({ responseHeaders: { "Retry-After": "20", "ReTrY-AfTeR-mS": "1200" } }, 1)).toBe(1200);
  expect(modelRetryDelay({ cause: { responseHeaders: { "Retry-After": "Wed, 30 Dec 2026 12:00:03 GMT" } } }, 1)).toBe(3000);
  expect(modelRetryDelay({ responseHeaders: { "Retry-After": "120" } }, 1)).toBe(30000);
  expect(modelRetryDelay({ responseHeaders: { "Retry-After": "0.001" } }, 2)).toBeGreaterThanOrEqual(1000);
});

test("a gateway stream timeout consumes one transient retry, even through a wrapper", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () => { throw new Error("Stream exceeded maximum duration", { cause: { code: "gateway_stream_timeout" } }); },
  });
  const first = setup(model);
  let heartbeatDetails: unknown;
  first.environment.on("heartbeat", (value) => { heartbeatDetails = value; });
  await expect(first.environment.run(first.activities.invokeModelStreaming, call)).rejects.toMatchObject({ nonRetryable: false });
  const retry = setup(model, { attempt: 2, heartbeatDetails });
  await expect(retry.environment.run(retry.activities.invokeModelStreaming, call)).rejects.toMatchObject({ nonRetryable: true });
  expect(model.doStreamCalls).toHaveLength(2);
});

const user = { authenticator: "test", principalType: "user", principalId: "same", issuer: "issuer", subject: "subject", attributes: { tenant: "a" } };
const key = { id: "mock", authKey: "account" };

function credentialed(definition: DefinedModel, fallback = streaming(finish)) {
  const { environment, published } = setup(fallback);
  const run = (
    caller: CredentialedModelCall["caller"] = user, streamingTopic?: string, steered?: true, retry: CredentialedModelCall["retry"] = {},
  ): Promise<CredentialedModelAttempt> =>
    environment.run<[], CredentialedModelAttempt, () => Promise<CredentialedModelAttempt>>(async () => await callCredentialedModel({
      agent: "mock", modelId: definition.id, credential: { name: modelSignInName(definition), revision: "rev" },
      callId: "turn:model:1", snapshot: "turn:opening", turn: { id: "turn", auth: caller, now: 0 },
      modelCall: { options, streamingTopic }, caller, steered, counted: {}, retry,
    }, definition, model => wrapLanguageModel({ model, middleware: [] }), undefined));
  return { run, environment, published };
}

test("each call resolves credentials by tenant, issuer and user, while omitting transport metadata", async () => {
  const tokens = new Map<string, string>();
  const definition = defineModel({
    ...key,
    auth: {
      principalType: "user",
      async getToken({ principal }) {
        if (principal.type !== "user") throw new Error("Expected a user.");
        const scope = [principal.attributes?.tenant, principal.issuer, principal.id].join("-");
        let token = tokens.get(scope);
        if (token === undefined) tokens.set(scope, token = `fixture-secret-${scope}`);
        return { token };
      },
    },
    create: ({ token }) => new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: token.slice("fixture-secret-".length) }],
        usage, finishReason: { unified: "stop", raw: undefined }, warnings: [],
        request: { body: { token } }, response: { id: "ok", headers: { authorization: token } },
      }),
    }),
  });
  const { run } = credentialed(definition);
  const results = await Promise.all([
    run(user),
    run({ ...user, attributes: { tenant: "b" } }),
    run({ ...user, issuer: "other" }),
    run({ ...user, principalId: "another" }),
    run(user),
  ]);
  expect(results.map(outcome => outcome.result?.content)).toEqual(
    ["a-issuer-same", "b-issuer-same", "a-other-same", "a-issuer-another", "a-issuer-same"]
      .map(text => [{ type: "text", text }]),
  );
  expect(tokens.size).toBe(4);
  expect(JSON.stringify(results)).not.toContain("fixture-secret-");
});

test("credentialed streams omit raw payloads and reject secret-bearing events including split tokens", async () => {
  const token = "fake-test-secret";
  const parts: ModelPart[] = [{ type: "raw", rawValue: token }, { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: "hello" }, { type: "text-end", id: "a" }, finish];
  const definition = defineModel({
    ...key,
    auth: { getToken: async () => ({ token }) },
    create: () => new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream(parts),
        request: { body: token }, response: { headers: { authorization: token } },
      }),
    }),
  });
  const { run, published, environment } = credentialed(definition);
  const heartbeats = vi.fn();
  environment.on("heartbeat", heartbeats);
  const { result } = await run(user, "model");
  expect(result?.content).toEqual([{ type: "text", text: "hello" }]);
  expect(JSON.stringify(result)).not.toContain(token);
  const refused = async () => {
    const failure = await run(user, "model").catch((error: unknown) => error as ApplicationFailure);
    expect(failure).toMatchObject({ type: "MODEL_CALL_FAILED", nonRetryable: true });
    expect(JSON.stringify([(failure as ApplicationFailure).message, (failure as ApplicationFailure).details])).not.toContain(token);
  };
  parts.splice(0, parts.length, { type: "error", error: token });
  await refused();
  parts.splice(0, parts.length,
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: token.slice(0, 5) },
    { type: "text-delta", id: "a", delta: token.slice(5) },
    { type: "text-end", id: "a" }, finish);
  await refused();
  expect(published.flatMap(({ part }) => typeof part === "object" && part !== null && "delta" in part ? [part.delta] : [])).toEqual(["hello"]);
  expect(JSON.stringify(published)).not.toContain(token);
  expect(JSON.stringify(heartbeats.mock.calls)).not.toContain(token);
});

test("a user model refuses absent, invalid and steered callers before reading a token", async () => {
  const fallback = streaming(finish);
  const getToken = vi.fn(async () => ({ token: "" }));
  const create = vi.fn(() => fallback);
  const { run } = credentialed(defineModel({ ...key, auth: { principalType: "user", getToken }, create }));
  for (const caller of [null, { ...user, principalType: "app" }, { ...user, principalId: " " }]) {
    expect(await run(caller, "model")).toMatchObject({ failure: { code: "MODEL_AUTHORIZATION_FAILED" } });
  }
  expect(await run(user, undefined, true)).toMatchObject({ failure: { code: "MODEL_AUTHORIZATION_FAILED" } });
  expect(getToken).not.toHaveBeenCalled();

  const secret = "fake-test-secret";
  expect(await run()).toMatchObject({ failure: { code: "MODEL_CREDENTIAL_FAILED" } });
  getToken.mockRejectedValueOnce(new Error(secret));
  expect(await run()).toMatchObject({ failure: { code: "MODEL_CREDENTIAL_FAILED" } });
  getToken.mockResolvedValueOnce({ token: secret, expiresAt: 0 } as { token: string });
  expect(await run()).toMatchObject({ failure: { code: "MODEL_CREDENTIAL_FAILED" } });
  expect(create).not.toHaveBeenCalled();

  getToken.mockResolvedValueOnce({ token: secret });
  create.mockImplementationOnce(() => { throw new Error(secret); });
  expect(await run()).toMatchObject({ failure: { code: "MODEL_CREATE_FAILED" } });
  getToken.mockResolvedValueOnce({ token: secret });
  create.mockImplementationOnce(() => new MockLanguageModelV4({
    doGenerate: async () => { throw new Error(secret); },
  }));
  const failed = await run().catch((error: unknown) => error as ApplicationFailure);
  expect(failed).toMatchObject({ type: "MODEL_CALL_FAILED", nonRetryable: true });
  expect(JSON.stringify([(failed as ApplicationFailure).message, (failed as ApplicationFailure).details])).not.toContain(secret);
});

test("a provider 401 asks the workflow to renew, and the renewed call evicts once without exposing the rejected token", async () => {
  const rejected = "rejected-fixture-secret";
  const next = "renewed-fixture-secret";
  const evict = vi.fn();
  const getToken = vi.fn().mockResolvedValueOnce({ token: rejected }).mockResolvedValue({ token: next });
  const create = vi.fn(({ token }: { token: string }) => streaming(...(token === rejected
    ? [{ type: "error", error: Object.assign(new Error(token), { statusCode: 401 }) }] as ModelPart[]
    : [finish])));
  const { run, published } = credentialed(defineModel({ ...key, auth: { getToken, evict }, create }));
  const expired = await run(user, "model");
  expect(expired).toMatchObject({ renew: true });
  expect(JSON.stringify(expired)).not.toContain(rejected);
  expect(evict).not.toHaveBeenCalled();
  expect(await run(user, "model", undefined, { renewed: true, restart: true })).toHaveProperty("result");
  expect(getToken).toHaveBeenCalledTimes(2);
  expect(evict).toHaveBeenCalledTimes(1);
  expect(create.mock.calls.flat().map(({ token }) => token)).toEqual([rejected, next]);
  expect(published.map(({ part }) => (part as { type: string }).type)).toEqual([MODEL_RESTART, "finish"]);
  expect(JSON.stringify(published)).not.toContain(rejected);
});

test("the model definition keys sign-in by authKey or connector and validates the authoring contract", () => {
  const input = { ...key, auth: { getToken: async () => ({ token: "fake" }) }, create: () => streaming(finish) };
  expect(() => defineModel({ ...input, id: " " })).toThrow(/"id" field/);
  expect(() => defineModel({ ...input, authKey: "bad key" })).toThrow(/"authKey" field/);
  expect(() => defineModel({ ...input, authKey: undefined })).toThrow(/Set "authKey"/);
  expect(() => defineModel({ ...input, auth: {} } as never)).toThrow(/"auth.getToken"/);
  expect(isDefinedModel(input)).toBe(false);
  const branded = defineModel({ ...input, authKey: undefined, auth: { ...input.auth, vercelConnect: { connector: "vendor/project" } } });
  expect(isDefinedModel(branded)).toBe(true);
  expect(isDefinedModel({ ...branded })).toBe(false);
  expect(branded.auth.principalType).toBe("app");
  expect(modelSignInName(branded)).toBe("eve__model__vendor_project");
  expect(modelSignInName(defineModel(input))).toBe("eve__model__account");
});

test("a credentialed model publishes text before the provider finishes", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { run, published } = credentialed(defineModel({
    ...key,
    auth: { getToken: async () => ({ token: "streaming-model-token" }) },
    create: () => new MockLanguageModelV4({
      async doStream() {
        return { stream: new ReadableStream<ModelPart>({
          async start(controller) {
            controller.enqueue({ type: "text-start", id: "text" });
            controller.enqueue({ type: "text-delta", id: "text", delta: "Visible now" });
            started.resolve();
            await release.promise;
            controller.enqueue({ type: "text-end", id: "text" });
            controller.enqueue(finish);
            controller.close();
          },
        }) };
      },
    }),
  }));
  const pending = run(user, "model");
  try {
    await started.promise;
    await expect.poll(() => published.map(({ part }) => part)).toContainEqual({
      type: "text-delta", id: "text", delta: "Visible now",
    });
  } finally {
    release.resolve();
    await pending;
  }
});
