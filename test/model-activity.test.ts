import type { Client } from "@temporalio/client";
import { ApplicationFailure, defaultPayloadConverter } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { DefaultLogger } from "@temporalio/worker";
import { decodePayloadWire } from "@temporalio/workflow-streams/workflow";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import { createModelActivities, type ModelCall, type ModelPart, type ModelResult } from "../src/model-activity.js";
import { credentialModels, defineModel, type DefinedModel } from "../src/model-credentials.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish: ModelPart = { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage };
// The workflow's abort signal arrives as an empty object.
const options = { prompt: [], abortSignal: {} } as unknown as ModelCall;
const call = { modelId: "mock", options, streamingTopic: "model" };

function setup(model: MockLanguageModelV4, definitions?: DefinedModel[]) {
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
  const environment = new MockActivityEnvironment({}, { logger: new DefaultLogger("ERROR"), client });
  const activities = createModelActivities(new MockProviderV4({ languageModels: { mock: model } }), credentialModels(definitions));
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

  expect(model.doStreamCalls[0]?.abortSignal).toBe(environment.context.cancellationSignal);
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

const user = { authenticator: "test", principalType: "user", principalId: "same", issuer: "issuer", subject: "subject", attributes: { tenant: "a" } };
const key = { id: "mock", authKey: "account" };

test("one worker resolves a fresh model per user, tenant and attempt without returning provider credentials", async () => {
  let calls = 0;
  const definition = defineModel({
    ...key,
    auth: {
      async getToken({ caller, principal, authKey, modelId }) {
        expect(caller).toMatchObject({ authenticator: "test", subject: "subject" });
        expect(principal).toMatchObject({ type: "user", id: caller.principalId, issuer: caller.issuer, attributes: caller.attributes });
        expect([authKey, modelId]).toEqual(["account", "mock"]);
        return { token: `test-key-${caller.attributes.tenant}-${++calls}` };
      },
    },
    create: ({ token }) => new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: token.slice("test-key-".length) }],
        usage, finishReason: { unified: "stop", raw: undefined }, warnings: [],
        request: { body: { token } }, response: { id: "ok", headers: { authorization: token } },
      }),
    }),
  });
  const fallback = streaming(finish);
  const { activities, environment } = setup(fallback, [definition]);
  const generate = (tenant: string): Promise<ModelResult> => environment.run(activities.invokeModel, {
    modelId: "mock", options, caller: { ...user, attributes: { tenant } },
  });
  const results = await Promise.all([generate("a"), generate("b")]);
  results.push(await generate("a"));
  expect(results.map(result => result.content)).toEqual(["a-1", "b-2", "a-3"].map(text => [{ type: "text", text }]));
  expect(JSON.stringify(results)).not.toContain("test-key-");
  expect(fallback.doGenerateCalls).toHaveLength(0);
});

test("credentialed streams omit raw payloads and transport metadata and reject secret-bearing events", async () => {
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
  const { environment, activities, published } = setup(streaming(finish), [definition]);
  const run = (): Promise<ModelResult> => environment.run(activities.invokeModelStreaming, { ...call, caller: user });
  const result = await run();
  expect(result.content).toEqual([{ type: "text", text: "hello" }]);
  expect(JSON.stringify(result)).not.toContain(token);
  for (const part of [{ type: "error", error: token }, { type: "text-delta", id: "a", delta: token }] as const) {
    parts.splice(0, parts.length, part);
    await expect(run()).rejects.toMatchObject({ message: "The credentialed model call failed." });
  }
  expect(JSON.stringify(published)).not.toContain(token);
});

test("a protected ID never falls back to worker credentials for an absent, invalid or unauthorized user", async () => {
  const fallback = streaming(finish);
  const getToken = vi.fn(async () => ({ token: "" }));
  const create = vi.fn(() => fallback);
  const definition = defineModel({ ...key, auth: { getToken }, create });
  const { environment, activities } = setup(fallback, [definition]);
  for (const caller of [undefined, { ...user, principalType: "app" }, { ...user, principalId: " " }]) {
    await expect(environment.run(activities.invokeModelStreaming, { ...call, caller })).rejects.toMatchObject({
      nonRetryable: true, type: "ModelPrincipalRequired",
    });
  }
  expect(getToken).not.toHaveBeenCalled();
  const denied = () => expect(environment.run(activities.invokeModel, { modelId: "mock", caller: user, options }))
    .rejects.toMatchObject({ nonRetryable: true, message: "Could not authorize this model for the caller." });
  await denied();
  getToken.mockRejectedValueOnce(new Error("fake-test-secret"));
  await denied();
  const expired = { token: "fake-test-secret", expiresAt: 0 };
  getToken.mockResolvedValueOnce(expired);
  await denied();
  expect(create).not.toHaveBeenCalled();
  getToken.mockResolvedValueOnce({ token: "fake-test-secret" });
  create.mockImplementationOnce(() => { throw new Error("fake-test-secret"); });
  await denied();
  getToken.mockResolvedValueOnce({ token: "fake-test-secret" });
  create.mockImplementationOnce(() => new MockLanguageModelV4({
    doGenerate: async () => { throw new Error("fake-test-secret"); },
  }));
  await expect(environment.run(activities.invokeModel, { modelId: "mock", caller: user, options }))
    .rejects.toMatchObject({ message: "The credentialed model call failed." });
  expect(fallback.doGenerateCalls).toHaveLength(0);
  expect(fallback.doStreamCalls).toHaveLength(0);
});

test("model registration rejects invalid or conflicting definitions", () => {
  const input = { ...key, auth: { getToken: async () => ({ token: "fake" }) }, create: () => streaming(finish) };
  expect(() => defineModel({ ...input, id: " " })).toThrow();
  expect(() => defineModel({ ...input, authKey: "bad key" })).toThrow();
  expect(() => credentialModels([input as unknown as DefinedModel])).toThrow();
  expect(() => credentialModels([defineModel(input), defineModel(input)])).toThrow();
});
