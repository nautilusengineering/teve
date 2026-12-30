import type { Client } from "@temporalio/client";
import { ApplicationFailure, defaultPayloadConverter } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { DefaultLogger } from "@temporalio/worker";
import { decodePayloadWire } from "@temporalio/workflow-streams/workflow";
import { wrapLanguageModel } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import { createModelActivities, type ModelCall, type ModelPart, type ModelResult } from "../src/model-activity.js";
import { defineModel, isDefinedModel, modelSignInName, type DefinedModel } from "../src/model-credentials.js";
import { callCredentialedModel, type CredentialedModelAttempt, type CredentialedModelCall } from "../src/credentialed-model-activity.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish: ModelPart = { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage };
// The workflow's abort signal arrives as an empty object.
const options = { prompt: [], abortSignal: {} } as unknown as ModelCall;
const call = { modelId: "mock", options, streamingTopic: "model" };

function setup(model: MockLanguageModelV4) {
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

function credentialed(definition: DefinedModel, fallback = streaming(finish)) {
  const { environment, published } = setup(fallback);
  const run = (caller: CredentialedModelCall["caller"] = user, streamingTopic?: string, steered?: true): Promise<CredentialedModelAttempt> =>
    environment.run<[], CredentialedModelAttempt, () => Promise<CredentialedModelAttempt>>(async () => await callCredentialedModel({
      agent: "mock", modelId: definition.id, credential: { name: modelSignInName(definition), revision: "rev" },
      callId: "turn:model:1", snapshot: "turn:opening", turn: { id: "turn", auth: caller, now: 0 },
      modelCall: { options, streamingTopic }, caller, steered,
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
  parts.splice(0, parts.length, { type: "error", error: token });
  expect(await run(user, "model")).toMatchObject({ failure: { code: "MODEL_CALL_FAILED" } });
  parts.splice(0, parts.length,
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: token.slice(0, 5) },
    { type: "text-delta", id: "a", delta: token.slice(5) },
    { type: "text-end", id: "a" }, finish);
  expect(await run(user, "model")).toMatchObject({ failure: { code: "MODEL_CALL_FAILED" } });
  expect(published.flatMap(({ part }) => typeof part === "object" && part !== null && "delta" in part ? [part.delta] : [])).toEqual(["hello"]);
  expect(JSON.stringify(published)).not.toContain(token);
  expect(heartbeats.mock.calls.every(args => args.length < 2 && args[0] === undefined)).toBe(true);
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
  const failed = await run();
  expect(failed).toMatchObject({ failure: { code: "MODEL_CALL_FAILED" } });
  expect(JSON.stringify(failed)).not.toContain(secret);
});

test("a provider 401 evicts and resolves once before retrying without exposing the rejected token", async () => {
  const rejected = "rejected-fixture-secret";
  const next = "renewed-fixture-secret";
  const evict = vi.fn();
  const getToken = vi.fn().mockResolvedValueOnce({ token: rejected }).mockResolvedValue({ token: next });
  const create = vi.fn(({ token }: { token: string }) => streaming(...(token === rejected
    ? [{ type: "error", error: Object.assign(new Error(token), { statusCode: 401 }) }] as ModelPart[]
    : [finish])));
  const { run, published } = credentialed(defineModel({ ...key, auth: { getToken, evict }, create }));
  expect(await run(user, "model")).toHaveProperty("result");
  expect(getToken).toHaveBeenCalledTimes(2);
  expect(evict).toHaveBeenCalledTimes(1);
  expect(create.mock.calls.flat().map(({ token }) => token)).toEqual([rejected, next]);
  expect(published.map(({ part }) => part)).toHaveLength(1);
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
