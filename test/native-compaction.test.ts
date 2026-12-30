import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import type { ModelMessage } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { compactSession, getMessages, type SessionOutput, sendMessage } from "../src/client.js";
import { CHECKPOINT_MARKER } from "../src/compaction.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

type ModelPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P>
  ? P
  : never;

const usageOf = (prompt: unknown) => {
  const input = Math.max(100, Math.ceil(JSON.stringify(prompt).length / 4));
  return {
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 20, text: 20, reasoning: 0 },
  };
};

const streamParts = (parts: ModelPart[], prompt: unknown, reason: "stop" | "tool-calls" = "stop") => ({
  stream: convertArrayToReadableStream<ModelPart>([
    { type: "stream-start", warnings: [] },
    ...parts,
    { type: "finish", finishReason: { unified: reason, raw: undefined }, usage: usageOf(prompt) },
  ]),
});

const textStream = (text: string, prompt: unknown, providerMetadata?: Record<string, Record<string, string>>) =>
  streamParts(
    [
      { type: "text-start", id: "t-1" },
      {
        type: "text-delta",
        id: "t-1",
        delta: text,
        ...(providerMetadata !== undefined && { providerMetadata }),
      },
      { type: "text-end", id: "t-1" },
    ],
    prompt
  );

const long = (label: string) => `${label} ${"word ".repeat(260)}`.trim();

let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

let anthropicFailNative = false;
let anthropicUnsigned = false;
let openaiFailNative = false;
let anthropicModel: MockLanguageModelV4;
let openaiGatewayModel: MockLanguageModelV4;
let plainModel: MockLanguageModelV4;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("compaction");

  const addAgent = (name: string, agentTs: string, extra?: (dir: string) => void) => {
    const dir = path.join(root, "agents", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "instructions.md"), `Agent ${name}.`);
    writeFileSync(path.join(dir, "agent.ts"), agentTs);
    extra?.(dir);
  };

  addAgent(
    "anthropic-native",
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "claude-sonnet-4-6",
  compaction: { contextWindow: 4500, threshold: 0.5 },
});`,
    (dir) => {
      mkdirSync(path.join(dir, "tools"), { recursive: true });
      writeFileSync(
        path.join(dir, "tools", "big.ts"),
        `import { z } from "zod";
import { defineTool } from "@nautilusengineering/teve/tools";
export default defineTool({
  description: "Return a big string.",
  inputSchema: z.object({ size: z.number() }),
  execute: async ({ size }) => "x".repeat(size),
});`
      );
    }
  );

  addAgent(
    "openai-auto",
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "openai/gpt-5.4",
  compaction: { contextWindow: 4500, threshold: 0.5 },
});`
  );

  addAgent(
    "openai-native",
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "openai/gpt-5.4",
  compaction: { contextWindow: 4500, threshold: 0.5, strategy: "native" },
});`
  );

  addAgent(
    "strict-unsupported",
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "plain-model",
  compaction: { contextWindow: 4500, threshold: 0.5, strategy: "native" },
});`
  );

  const switchTargetKey = Symbol.for("teve.test.native-compaction-switch-target");
  (globalThis as Record<symbol, string>)[switchTargetKey] = "claude-sonnet-4-6";
  addAgent(
    "switcher",
    `import { defineAgent, defineDynamic } from "@nautilusengineering/teve";
export default defineAgent({
  model: defineDynamic(() => (globalThis as Record<symbol, string>)[Symbol.for("teve.test.native-compaction-switch-target")] ?? "claude-sonnet-4-6"),
  compaction: { contextWindow: 4500, threshold: 0.5 },
});`
  );

  anthropicModel = new MockLanguageModelV4({
    provider: "anthropic.messages",
    modelId: "claude-sonnet-4-6",
    doGenerate: async ({ prompt, providerOptions }) => {
      const anthropicOpts = providerOptions?.anthropic as Record<string, unknown> | undefined;
      if (anthropicOpts?.compaction !== undefined) {
        if (anthropicFailNative) {
          throw new Error("Anthropic compaction unavailable.");
        }
        return {
          content: [
            {
              type: "text",
              text: "Anthropic native summary.",
              providerMetadata: {
                anthropic: anthropicUnsigned
                  ? { type: "compaction" }
                  : { type: "compaction", signature: "sig-anthropic-1" },
              },
            },
          ],
          finishReason: { unified: "stop", raw: "end_turn" },
          usage: usageOf(prompt),
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: "Text fallback summary." }],
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: usageOf(prompt),
        warnings: [],
      };
    },
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      const text =
        last?.role === "user" && Array.isArray(last.content)
          ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")
          : "";
      if (text.startsWith("run-big")) {
        return streamParts(
          [{ type: "tool-call", toolName: "big", toolCallId: "call-big-1", input: JSON.stringify({ size: 6000 }) }],
          prompt,
          "tool-calls"
        );
      }
      if (text.startsWith("emit-signed-text")) {
        return textStream("Signed stream block.", prompt, {
          anthropic: { type: "compaction", signature: "sig-stream-1" },
        });
      }
      return textStream(`Anthropic reply: ${text}`, prompt);
    },
  });

  openaiGatewayModel = new MockLanguageModelV4({
    provider: "gateway",
    modelId: "openai/gpt-5.4",
    doGenerate: async ({ prompt, providerOptions }) => {
      const openaiOpts = providerOptions?.openai as Record<string, unknown> | undefined;
      if (openaiOpts?.compactionTrigger === true) {
        if (openaiFailNative) throw new Error("OpenAI native compaction unavailable.");
        return {
          content: [
            {
              type: "custom",
              kind: "openai.compaction",
              providerMetadata: { openai: { encryptedContent: "enc-openai-1" } },
            },
          ],
          finishReason: { unified: "stop", raw: "completed" },
          usage: usageOf(prompt),
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: "OpenAI text fallback summary." }],
        finishReason: { unified: "stop", raw: "completed" },
        usage: usageOf(prompt),
        warnings: [],
      };
    },
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      const text =
        last?.role === "user" && Array.isArray(last.content)
          ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")
          : "";
      return textStream(`OpenAI reply: ${text}`, prompt);
    },
  });

  plainModel = new MockLanguageModelV4({
    provider: "custom",
    modelId: "plain-model",
    doGenerate: async ({ prompt }) => ({
      content: [{ type: "text", text: "Plain summary." }],
      finishReason: { unified: "stop", raw: undefined },
      usage: usageOf(prompt),
      warnings: [],
    }),
    doStream: async ({ prompt }) => textStream("Plain reply.", prompt),
  });

  const provider = new MockProviderV4({
    languageModels: {
      "claude-sonnet-4-6": anthropicModel,
      "openai/gpt-5.4": openaiGatewayModel,
      "plain-model": plainModel,
    },
  });

  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    provider,
    taskQueue: "teve-native-compaction",
  });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const runTurn = async (agent: string, session: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, {
    agent,
    session,
    text,
    taskQueue: "teve-native-compaction",
  })) {
    if (output.type !== "text.delta") outputs.push(output);
  }
  return outputs;
};

test("Anthropic native compaction preserves signed blocks across turns, inserts Continue. mid-turn, and preserves streamed text metadata", async () => {
  anthropicFailNative = false;
  anthropicUnsigned = false;

  await runTurn("anthropic-native", "stream-meta", "emit-signed-text");
  const metaMessages = await getMessages(client, { agent: "anthropic-native", session: "stream-meta" });
  expect(metaMessages.at(-1)).toMatchObject({
    role: "assistant",
    content: [
      {
        type: "text",
        text: "Signed stream block.",
        providerOptions: { anthropic: { type: "compaction", signature: "sig-stream-1" } },
      },
    ],
  });

  for (const label of ["one", "two", "three"]) {
    await runTurn("anthropic-native", "anth-1", long(label));
  }
  const genBefore = anthropicModel.doGenerateCalls.length;
  const compacted = await runTurn("anthropic-native", "anth-1", "fourth question");
  expect(compacted.find((e) => e.type === "context.settled")).toMatchObject({
    kind: "compaction",
    outcome: "completed",
    stage: "native",
  });
  expect(anthropicModel.doGenerateCalls.length).toBe(genBefore + 1);
  const compactCall = anthropicModel.doGenerateCalls.at(-1)!;
  expect(compactCall.providerOptions).toMatchObject({ anthropic: { compaction: { type: "summarize" } } });
  expect(compactCall.tools?.some((t) => t.name === "big")).toBe(true);

  const stored = await getMessages(client, { agent: "anthropic-native", session: "anth-1" });
  expect(stored[0]).toMatchObject({
    role: "assistant",
    content: [
      {
        type: "text",
        text: "Anthropic native summary.",
        providerOptions: { anthropic: { type: "compaction", signature: "sig-anthropic-1" } },
      },
    ],
  });
  expect(stored[1]).toEqual({ role: "user", content: "fourth question" });

  await runTurn("anthropic-native", "anth-mid", "run-big");
  const midStreamCall = anthropicModel.doStreamCalls.at(-1)!;
  expect(midStreamCall.prompt.some((m) => m.role === "user" && JSON.stringify(m.content).includes("Continue."))).toBe(
    true
  );
});

test("OpenAI native compaction via gateway pins gateway.only and replays custom compaction records", async () => {
  for (const label of ["one", "two", "three"]) {
    await runTurn("openai-native", "oai-1", long(label));
  }
  const genBefore = openaiGatewayModel.doGenerateCalls.length;
  const compacted = await runTurn("openai-native", "oai-1", "fourth openai");
  expect(compacted.find((e) => e.type === "context.settled")).toMatchObject({
    kind: "compaction",
    outcome: "completed",
    stage: "native",
  });
  expect(openaiGatewayModel.doGenerateCalls.length).toBe(genBefore + 1);
  expect(openaiGatewayModel.doGenerateCalls.at(-1)?.providerOptions).toMatchObject({
    openai: { compactionTrigger: true },
    gateway: { only: ["openai"] },
  });

  const stored = await getMessages(client, { agent: "openai-native", session: "oai-1" });
  expect(stored[0]).toMatchObject({
    role: "assistant",
    content: [
      {
        type: "custom",
        kind: "openai.compaction",
        providerOptions: { openai: { encryptedContent: "enc-openai-1" } },
      },
    ],
  });

  await runTurn("openai-native", "oai-1", "follow up");
  const nextCall = openaiGatewayModel.doStreamCalls.at(-1)!;
  expect(nextCall.providerOptions).toMatchObject({ gateway: { only: ["openai"] } });
  expect(JSON.stringify(nextCall.prompt)).toContain("openai.compaction");
});

test("auto strategy falls back to text compaction on unsigned or failing native responses", async () => {
  anthropicFailNative = false;
  anthropicUnsigned = true;
  try {
    for (const label of ["one", "two", "three"]) {
      await runTurn("anthropic-native", "fallback-unsigned", long(label));
    }
    const events = await runTurn("anthropic-native", "fallback-unsigned", "fourth unsigned");
    expect(events.find((e) => e.type === "context.settled")).toMatchObject({
      kind: "compaction",
      outcome: "completed",
      stage: "tail",
    });
    const stored = await getMessages(client, { agent: "anthropic-native", session: "fallback-unsigned" });
    expect(stored[0]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
  } finally {
    anthropicUnsigned = false;
  }

  anthropicFailNative = true;
  try {
    for (const label of ["one", "two", "three"]) {
      await runTurn("anthropic-native", "fallback-error", long(label));
    }
    const events = await runTurn("anthropic-native", "fallback-error", "fourth error");
    expect(events.find((e) => e.type === "context.settled")).toMatchObject({
      kind: "compaction",
      outcome: "completed",
      stage: "tail",
    });
  } finally {
    anthropicFailNative = false;
  }
});

test("native strategy rejects unsupported models and loader rejects strategy native with compaction.model", async () => {
  const events = await runTurn("strict-unsupported", "strict-1", "hello");
  expect(events.at(-1)).toMatchObject({
    type: "turn.error",
    message: expect.stringContaining("does not support native compaction"),
  });

  const badRoot = copyFixture("compaction");
  const badDir = path.join(badRoot, "agents", "bad-native");
  mkdirSync(badDir, { recursive: true });
  writeFileSync(path.join(badDir, "instructions.md"), "Bad.");
  writeFileSync(
    path.join(badDir, "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "claude-sonnet-4-6",
  compaction: { strategy: "native", model: "other" },
});`
  );
  try {
    const badRegistry = new AgentRegistry(badRoot);
    const errors = await badRegistry.load();
    expect(errors.join("\n")).toContain('`compaction.strategy: "native"` cannot be combined with `compaction.model`');
  } finally {
    rmSync(badRoot, { recursive: true, force: true });
  }
});

test("switching providers strips unreadable native compaction blocks from the request", async () => {
  anthropicFailNative = false;
  anthropicUnsigned = false;
  const switchTargetKey = Symbol.for("teve.test.native-compaction-switch-target");
  (globalThis as Record<symbol, string>)[switchTargetKey] = "claude-sonnet-4-6";
  const allEvents: SessionOutput[] = [];
  for (const label of ["one", "two", "three"]) {
    allEvents.push(...(await runTurn("switcher", "switch-1", long(label))));
  }
  allEvents.push(...(await runTurn("switcher", "switch-1", long("compact on anthropic"))));
  expect(allEvents.find((e) => e.type === "context.settled")).toMatchObject({
    kind: "compaction",
    outcome: "completed",
    stage: "native",
  });

  (globalThis as Record<symbol, string>)[switchTargetKey] = "openai/gpt-5.4";
  const afterSwitch = await runTurn("switcher", "switch-1", "switch-openai please");
  expect(afterSwitch.at(-1)).toMatchObject({ type: "turn.end" });
  const openaiCall = openaiGatewayModel.doStreamCalls.at(-1)!;
  expect(JSON.stringify(openaiCall.prompt)).not.toContain("sig-anthropic-1");
  expect(JSON.stringify(openaiCall.prompt)).not.toContain("Anthropic native summary.");
  const stored: ModelMessage[] = await getMessages(client, { agent: "switcher", session: "switch-1" });
  expect(JSON.stringify(stored)).toContain("sig-anthropic-1");
});

test("text compaction fallback after OpenAI native compaction keeps the native record intact", async () => {
  openaiFailNative = false;
  try {
    for (const label of ["one", "two", "three"]) {
      await runTurn("openai-auto", "oai-keep-1", long(label));
    }
    const nativeEvents = await runTurn("openai-auto", "oai-keep-1", "trigger native");
    expect(nativeEvents.find((e) => e.type === "context.settled")).toMatchObject({
      kind: "compaction",
      outcome: "completed",
      stage: "native",
    });

    openaiFailNative = true;
    const fallbackEvents: SessionOutput[] = [];
    for (const label of ["four", "five", "six", "seven"]) {
      fallbackEvents.push(...(await runTurn("openai-auto", "oai-keep-1", long(label))));
    }
    expect(fallbackEvents.find((e) => e.type === "context.settled")).toMatchObject({
      kind: "compaction",
      outcome: "completed",
      stage: "tail",
    });

    const stored = await getMessages(client, { agent: "openai-auto", session: "oai-keep-1" });
    expect(stored[0]).toMatchObject({
      role: "assistant",
      content: [
        {
          type: "custom",
          kind: "openai.compaction",
          providerOptions: { openai: { encryptedContent: "enc-openai-1" } },
        },
      ],
    });
    expect(stored[1]).toEqual({ role: "user", content: CHECKPOINT_MARKER });
    expect(stored[2]).toEqual({ role: "assistant", content: "OpenAI text fallback summary." });
  } finally {
    openaiFailNative = false;
  }
});

test("manual compaction resolves the current dynamic model and stores its native record without a continuation", async () => {
  const settings = globalThis as Record<symbol, string>;
  const key = Symbol.for("teve.test.native-compaction-switch-target");
  const original = settings[key];
  const ref = { agent: "switcher", session: "manual-switch" };
  try {
    settings[key] = "claude-sonnet-4-6";
    await runTurn(ref.agent, ref.session, "first");
    settings[key] = "openai/gpt-5.4";
    const calls = openaiGatewayModel.doGenerateCalls.length;
    await compactSession(client, ref);
    expect(openaiGatewayModel.doGenerateCalls).toHaveLength(calls + 1);
    expect(openaiGatewayModel.doGenerateCalls.at(-1)?.providerOptions).toMatchObject({
      openai: { compactionTrigger: true }, gateway: { only: ["openai"] },
    });
    expect(await getMessages(client, ref)).toMatchObject([
      { role: "assistant", content: [{ type: "custom", kind: "openai.compaction" }] },
    ]);
  } finally {
    if (original === undefined) delete settings[key];
    else settings[key] = original;
  }
});
