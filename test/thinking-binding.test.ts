import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createAnthropic } from "@ai-sdk/anthropic";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { customProvider, generateText, jsonSchema, Output, streamText, wrapProvider } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { beforeAll, describe, expect, test } from "vitest";
import { type SessionOutput, sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { requestBodyMiddleware } from "../src/request-body.js";
import { supportsThinkingBlockBinding, thinkingBindingMiddleware } from "../src/thinking-binding.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

const SIGNATURE_MISMATCH_MESSAGE =
  'messages.1.content.1: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header.';

beforeAll(() => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
});

const sse = (events: Record<string, unknown>[]) =>
  events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

type CapturedRequest = {
  headers: Headers;
  body: Record<string, unknown>;
};

function scriptedAnthropic(
  handler: (call: CapturedRequest, index: number) => Response | Promise<Response>
) {
  const requests: CapturedRequest[] = [];
  const anthropic = createAnthropic({
    apiKey: "not-a-key",
    fetch: async (_url, init) => {
      const request: CapturedRequest = {
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      requests.push(request);
      return await handler(request, requests.length - 1);
    },
  });
  const provider = wrapProvider({
    provider: anthropic,
    languageModelMiddleware: [thinkingBindingMiddleware(), requestBodyMiddleware()],
  });
  return { provider, requests };
}

const okJson = (model: string, text = "ok") =>
  new Response(
    JSON.stringify({
      id: "msg_ok",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 2 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

const errorJson = (status: number, message: string) =>
  new Response(
    JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }),
    { status, headers: { "content-type": "application/json" } }
  );

const priorThinkingMessages = [
  { role: "user" as const, content: "Turn 1" },
  {
    role: "assistant" as const,
    content: [
      { type: "reasoning" as const, text: "stale thought", providerOptions: { anthropic: { signature: "sig-old" } } },
      { type: "text" as const, text: "Reply 1" },
    ],
  },
  { role: "user" as const, content: "Turn 2" },
];

describe("supportsThinkingBlockBinding", () => {
  test("matches preserved-thinking Claude models on Anthropic and AI Gateway only", () => {
    for (const model of [
      { provider: "anthropic.messages", modelId: "claude-fable-5-2" },
      { provider: "anthropic.messages", modelId: "claude-fable-5-1" },
      { provider: "anthropic.messages", modelId: "claude-opus-5-5" },
      { provider: "anthropic.messages", modelId: "claude-sonnet-5-5" },
      { provider: "gateway", modelId: "anthropic/claude-fable-5.2" },
      { provider: "gateway", modelId: "anthropic/claude-fable-5.1" },
      { provider: "gateway", modelId: "anthropic/claude-opus-5.5" },
      { provider: "gateway", modelId: "anthropic/claude-opus-5.5-fast" },
      { provider: "gateway", modelId: "anthropic/claude-sonnet-5.5" },
    ]) {
      expect(supportsThinkingBlockBinding(model)).toBe(true);
    }

    for (const model of [
      { provider: "anthropic.messages", modelId: "claude-sonnet-5" },
      { provider: "anthropic.messages", modelId: "claude-haiku-5-5" },
      { provider: "anthropic.messages", modelId: "claude-opus-4-8" },
      { provider: "gateway", modelId: "anthropic/claude-sonnet-5" },
      { provider: "gateway", modelId: "anthropic/claude-haiku-5.5" },
      { provider: "gateway", modelId: "openai/gpt-6.2-sol" },
      { provider: "amazon-bedrock", modelId: "anthropic.claude-opus-5-5-v1:0" },
      { provider: "mock-provider", modelId: "mock" },
    ]) {
      expect(supportsThinkingBlockBinding(model)).toBe(false);
    }
  });
});

describe("thinkingBindingMiddleware", () => {
  test("sets drop_block and thinking-binding-controls beta by default on preserved-thinking models", async () => {
    const { provider, requests } = scriptedAnthropic(({ body }) => okJson(String(body.model)));

    await generateText({ model: provider.languageModel("claude-opus-5-5"), prompt: "hi" });
    expect(requests[0]?.headers.get("anthropic-beta")).toContain("thinking-binding-controls-2026-08-01");
    expect(requests[0]?.body.thinking).toEqual({
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });

    // Non-preserved Claude models do not receive block_binding.
    await generateText({ model: provider.languageModel("claude-sonnet-5"), prompt: "hi" });
    expect(requests[1]?.headers.get("anthropic-beta") ?? "").not.toContain("thinking-binding-controls-2026-08-01");
    expect(requests[1]?.body.thinking).toBeUndefined();
  });

  test("preserves caller thinking options, top-level reasoning, between_tools, and explicit error opt-out", async () => {
    const { provider, requests } = scriptedAnthropic(({ body }) => okJson(String(body.model)));

    // Existing adaptive thinking keeps display alongside drop_block.
    await generateText({
      model: provider.languageModel("claude-opus-5-5"),
      prompt: "hi",
      providerOptions: { anthropic: { thinking: { type: "adaptive", display: "updates" } } },
    });
    expect(requests[0]?.body.thinking).toEqual({
      type: "adaptive",
      display: "updates",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });

    // Top-level reasoning: "high" keeps summarized adaptive thinking alongside drop_block.
    await generateText({
      model: provider.languageModel("claude-opus-5-5"),
      prompt: "hi",
      reasoning: "high",
    });
    expect(requests[1]?.body.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });
    expect(requests[1]?.body.output_config).toEqual({ effort: "high" });

    // On Sonnet 5.5, top-level reasoning: "none" still maps to between_tools without block_binding.
    await generateText({
      model: provider.languageModel("claude-sonnet-5-5"),
      prompt: "hi",
      reasoning: "none",
    });
    expect(requests[2]?.body.thinking).toEqual({ type: "between_tools" });
    expect(requests[2]?.headers.get("anthropic-beta") ?? "").not.toContain("thinking-binding-controls-2026-08-01");

    // Explicit between_tools is left untouched.
    await generateText({
      model: provider.languageModel("claude-sonnet-5-5"),
      prompt: "hi",
      providerOptions: { anthropic: { thinking: { type: "between_tools" } } },
    });
    expect(requests[3]?.body.thinking).toEqual({ type: "between_tools" });

    // Explicit blockBinding: "error" is respected.
    await generateText({
      model: provider.languageModel("claude-opus-5-5"),
      prompt: "hi",
      providerOptions: { anthropic: { thinking: { blockBinding: { prefixMismatchBehavior: "error" } } } },
    });
    expect(requests[4]?.body.thinking).toEqual({
      block_binding: { prefix_mismatch_behavior: "error" },
    });
  });

  test("retries once without prior reasoning blocks on a 400 thinking-signature error while preserving schema key order", async () => {
    const schema = {
      type: "object" as const,
      additionalProperties: false,
      properties: { zebra: { type: "string" as const }, alpha: { type: "number" as const } },
      required: ["zebra", "alpha"],
    };
    const { provider, requests } = scriptedAnthropic(({ body }, index) => {
      if (index === 0) return errorJson(400, SIGNATURE_MISMATCH_MESSAGE);
      return okJson(String(body.model), '{"zebra":"ok","alpha":1}');
    });

    const result = await generateText({
      model: provider.languageModel("claude-opus-5-5"),
      messages: priorThinkingMessages,
      output: Output.object({ schema: jsonSchema(schema) }),
    });

    expect(result.output).toEqual({ zebra: "ok", alpha: 1 });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Turn 1" }] },
      { role: "assistant", content: [{ type: "text", text: "Reply 1" }] },
      { role: "user", content: [{ type: "text", text: "Turn 2" }] },
    ]);
    const format = (requests[1]?.body.output_config as { format?: { schema?: { properties?: Record<string, unknown> } } })?.format;
    expect(Object.keys(format?.schema?.properties ?? {})).toEqual(["zebra", "alpha"]);
  });

  test("falls back when an upstream rejects injected block_binding and still recovers from a subsequent signature mismatch", async () => {
    const { provider, requests } = scriptedAnthropic(({ body }, index) => {
      if (index === 0) {
        return errorJson(400, "Unexpected value(s) `thinking-binding-controls-2026-08-01` for the `anthropic-beta` header.");
      }
      if (index === 1) return errorJson(400, SIGNATURE_MISMATCH_MESSAGE);
      return okJson(String(body.model), "recovered");
    });

    const result = await generateText({
      model: provider.languageModel("claude-opus-5-5"),
      messages: priorThinkingMessages,
      maxRetries: 0,
    });

    expect(result.text).toBe("recovered");
    expect(requests).toHaveLength(3);
    expect(requests[0]?.headers.get("anthropic-beta")).toContain("thinking-binding-controls-2026-08-01");
    expect(requests[1]?.headers.get("anthropic-beta") ?? "").not.toContain("thinking-binding-controls-2026-08-01");
    expect(requests[1]?.body.thinking).toBeUndefined();
    expect(requests[2]?.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Turn 1" }] },
      { role: "assistant", content: [{ type: "text", text: "Reply 1" }] },
      { role: "user", content: [{ type: "text", text: "Turn 2" }] },
    ]);
  });

  test("does not swallow signature 400 when caller explicitly requested prefixMismatchBehavior: error, nor unrelated 400s", async () => {
    const { provider, requests } = scriptedAnthropic(() => errorJson(400, SIGNATURE_MISMATCH_MESSAGE));

    await expect(
      generateText({
        model: provider.languageModel("claude-opus-5-5"),
        messages: priorThinkingMessages,
        providerOptions: { anthropic: { thinking: { blockBinding: { prefixMismatchBehavior: "error" } } } },
        maxRetries: 0,
      })
    ).rejects.toThrow(/Invalid `signature` in `thinking` block/);
    expect(requests).toHaveLength(1);

    const unrelated = scriptedAnthropic(() => errorJson(400, "max_tokens is invalid"));
    await expect(
      generateText({
        model: unrelated.provider.languageModel("claude-opus-5-5"),
        messages: priorThinkingMessages,
        maxRetries: 0,
      })
    ).rejects.toThrow(/max_tokens is invalid/);
    expect(unrelated.requests).toHaveLength(1);
  });

  test("strips reasoning on Gateway and non-preserved models when a signature error occurs during streaming", async () => {
    const gatewayModel = new MockLanguageModelV4({
      provider: "gateway",
      modelId: "anthropic/claude-opus-5.5",
      doStream: async ({ prompt }) => {
        if (gatewayModel.doStreamCalls.length === 1) {
          throw Object.assign(new Error(SIGNATURE_MISMATCH_MESSAGE), { statusCode: 400 });
        }
        expect(
          prompt.some((message) => message.role === "assistant" && message.content.some((part) => part.type === "reasoning"))
        ).toBe(false);
        return {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "gateway ok" },
            { type: "text-end", id: "t1" },
            { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage },
          ]),
        };
      },
    });
    const wrapped = wrapProvider({
      provider: new MockProviderV4({ languageModels: { "anthropic/claude-opus-5.5": gatewayModel } }),
      languageModelMiddleware: [thinkingBindingMiddleware()],
    });

    const stream = streamText({
      model: wrapped.languageModel("anthropic/claude-opus-5.5"),
      messages: [
        ...priorThinkingMessages.slice(0, 2),
        {
          role: "assistant",
          content: [{ type: "reasoning", text: "only thought", providerOptions: { anthropic: { signature: "sig-only" } } }],
        },
        priorThinkingMessages[2]!,
      ],
      maxRetries: 0,
    });
    expect(await stream.text).toBe("gateway ok");
    expect(gatewayModel.doStreamCalls).toHaveLength(2);
    expect(gatewayModel.doStreamCalls[0]?.providerOptions).toEqual({
      anthropic: { thinking: { blockBinding: { prefixMismatchBehavior: "drop_block" } } },
    });
  });
});

test("a Temporal session sends drop_block and recovers if Anthropic still rejects a prior thinking signature after instructions change", async () => {
  const root = copyFixture("refusal");
  writeFileSync(
    path.join(root, "agents", "plain", "agent.ts"),
    'import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "claude-opus-5-5" });\n'
  );
  const requests: CapturedRequest[] = [];
  let turn2Rejected = false;
  const anthropic = createAnthropic({
    apiKey: "not-a-key",
    fetch: async (_url, init) => {
      const request: CapturedRequest = {
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      requests.push(request);
      const messages = request.body.messages as Array<{ role: string; content: unknown }>;
      const hasThinking = messages.some(
        (message) =>
          message.role === "assistant" &&
          Array.isArray(message.content) &&
          message.content.some((part) => typeof part === "object" && part !== null && (part as { type?: string }).type === "thinking")
      );
      if (hasThinking && !turn2Rejected) {
        turn2Rejected = true;
        return errorJson(400, SIGNATURE_MISMATCH_MESSAGE);
      }
      const message = {
        id: `msg_${requests.length}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      };
      const body = sse([
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: `thought ${requests.length}` } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: `sig-${requests.length}` } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: `reply ${requests.length}` } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } },
        { type: "message_stop" },
      ]);
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const provider = customProvider({ languageModels: { "claude-opus-5-5": anthropic("claude-opus-5-5") } });
  const registry = new AgentRegistry(root);
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  try {
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root,
      registry,
      connection: environment.nativeConnection,
      provider,
    });
    await worker.runUntil(async () => {
      const runTurn = async (text: string) => {
        const outputs: SessionOutput[] = [];
        for await (const output of sendMessage(environment.client, { agent: "plain", session: "thinking-recovery", text })) {
          outputs.push(output);
        }
        return outputs.at(-1);
      };

      expect(await runTurn("first turn")).toEqual({ type: "turn.end", text: "reply 1" });

      // Simulate instructions changing between turns (e.g. a daily date note or updated prompt).
      writeFileSync(path.join(root, "agents", "plain", "instructions.md"), "Updated instructions for day 2.\n");
      expect(await registry.load()).toEqual([]);

      expect(await runTurn("second turn")).toEqual({ type: "turn.end", text: "reply 3" });
    });

    expect(requests).toHaveLength(3);
    expect(requests[0]?.headers.get("anthropic-beta")).toContain("thinking-binding-controls-2026-08-01");
    expect(requests[0]?.body.thinking).toEqual({
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });
    expect(JSON.stringify(requests[1]?.body.messages)).toContain('"signature":"sig-1"');
    expect(JSON.stringify(requests[2]?.body.messages)).not.toContain('"type":"thinking"');
    expect(JSON.stringify(requests[2]?.body.system)).toContain("Updated instructions for day 2.");
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
