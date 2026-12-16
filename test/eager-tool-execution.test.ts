import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  getMessages,
  pendingInteractions,
  respond,
  type SessionOutput,
  sendMessage,
  sessionStreamOffset,
  streamTurn,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

type ModelPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P>
  ? P
  : never;

const usage = {
  inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

const stateKey = Symbol.for("teve.test.eager-tool-state");

interface EagerTestState {
  fastCalls: string[];
  onFastStart?: () => void;
  sideEffects: string[];
  onSideEffectStart?: () => void;
  gatedRuns: number;
}

const getState = (): EagerTestState => (globalThis as Record<symbol, EagerTestState>)[stateKey]!;

let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let retryPrompts: string[] = [];

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  (globalThis as Record<symbol, EagerTestState>)[stateKey] = {
    fastCalls: [],
    sideEffects: [],
    gatedRuns: 0,
  };

  root = copyFixture();
  const eagerDir = path.join(root, "agents", "eager");
  mkdirSync(path.join(eagerDir, "tools"), { recursive: true });
  writeFileSync(path.join(eagerDir, "instructions.md"), "Use tools eagerly.");
  writeFileSync(
    path.join(eagerDir, "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "eager-mock",
  experimental: { eagerToolExecution: true },
});`
  );
  writeFileSync(
    path.join(eagerDir, "tools", "fast_tool.ts"),
    `import { z } from "zod";
import { defineTool } from "@nautilusengineering/teve/tools";
export default defineTool({
  description: "Fast eager tool.",
  inputSchema: z.object({ tag: z.string() }),
  execute: async ({ tag }) => {
    const s = (globalThis as Record<symbol, { fastCalls: string[]; onFastStart?: () => void }>)[Symbol.for("teve.test.eager-tool-state")]!;
    s.fastCalls.push(tag);
    s.onFastStart?.();
    return { tag, ok: true };
  },
});`
  );
  writeFileSync(
    path.join(eagerDir, "tools", "side_effect_tool.ts"),
    `import { z } from "zod";
import { defineTool } from "@nautilusengineering/teve/tools";
export default defineTool({
  description: "Tool with external side effect.",
  inputSchema: z.object({ action: z.string() }),
  execute: async ({ action }) => {
    const s = (globalThis as Record<symbol, { sideEffects: string[]; onSideEffectStart?: () => void }>)[Symbol.for("teve.test.eager-tool-state")]!;
    s.sideEffects.push(action);
    s.onSideEffectStart?.();
    await new Promise((resolve) => setTimeout(resolve, 60));
    return { action, sent: true };
  },
});`
  );
  writeFileSync(
    path.join(eagerDir, "tools", "gated_tool.ts"),
    `import { z } from "zod";
import { defineTool } from "@nautilusengineering/teve/tools";
export default defineTool({
  description: "Approval-gated tool.",
  inputSchema: z.object({ action: z.string() }),
  approval: () => true,
  execute: async ({ action }) => {
    const s = (globalThis as Record<symbol, { gatedRuns: number }>)[Symbol.for("teve.test.eager-tool-state")]!;
    s.gatedRuns += 1;
    return { action, done: true };
  },
});`
  );

  let retryAttempt = 0;
  let alwaysFailAttempt = 0;

  const model = new MockLanguageModelV4({
    provider: "custom",
    modelId: "eager-mock",
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      if (last?.role === "tool") {
        const result = last.content.find((p) => p.type === "tool-result");
        return {
          stream: new ReadableStream<ModelPart>({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "text-start", id: "reply" });
              controller.enqueue({ type: "text-delta", id: "reply", delta: `Result: ${JSON.stringify(result?.output)}` });
              controller.enqueue({ type: "text-end", id: "reply" });
              controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage });
              controller.close();
            },
          }),
        };
      }
      const promptText = JSON.stringify(prompt);
      const text =
        last?.role === "user" && Array.isArray(last.content)
          ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")
          : "";

      if (text === "overlap") {
        const state = getState();
        let startedResolve!: () => void;
        const fastStarted = new Promise<void>((resolve) => {
          startedResolve = resolve;
        });
        state.onFastStart = startedResolve;
        return {
          stream: new ReadableStream<ModelPart>({
            async start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({
                type: "tool-call",
                toolCallId: "eager-overlap-1",
                toolName: "fast_tool",
                input: JSON.stringify({ tag: "during-stream" }),
              });
              await fastStarted;
              controller.enqueue({ type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
              controller.close();
            },
          }),
        };
      }

      if (promptText.includes("retry-settle")) {
        retryAttempt += 1;
        retryPrompts.push(promptText);
        if (retryAttempt === 1) {
          const state = getState();
          let startedResolve!: () => void;
          const started = new Promise<void>((resolve) => {
            startedResolve = resolve;
          });
          state.onSideEffectStart = startedResolve;
          return {
            stream: new ReadableStream<ModelPart>({
              async start(controller) {
                controller.enqueue({ type: "stream-start", warnings: [] });
                controller.enqueue({
                  type: "tool-call",
                  toolCallId: "call_0",
                  toolName: "side_effect_tool",
                  input: JSON.stringify({ action: "send-email" }),
                });
                await started;
                controller.enqueue({ type: "error", error: "transient stream drop" });
                controller.close();
              },
            }),
          };
        }
        return {
          stream: new ReadableStream<ModelPart>({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "text-start", id: "recovered" });
              controller.enqueue({
                type: "text-delta",
                id: "recovered",
                delta: promptText.includes("send-email") ? "Saw interrupted note, not resending." : "Resending!",
              });
              controller.enqueue({ type: "text-end", id: "recovered" });
              controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage });
              controller.close();
            },
          }),
        };
      }

      if (promptText.includes("always-fail")) {
        alwaysFailAttempt += 1;
        if (alwaysFailAttempt === 1) {
          const state = getState();
          let startedResolve!: () => void;
          const started = new Promise<void>((resolve) => {
            startedResolve = resolve;
          });
          state.onSideEffectStart = startedResolve;
          return {
            stream: new ReadableStream<ModelPart>({
              async start(controller) {
                controller.enqueue({ type: "stream-start", warnings: [] });
                controller.enqueue({
                  type: "tool-call",
                  toolCallId: "fail-se-1",
                  toolName: "side_effect_tool",
                  input: JSON.stringify({ action: "charge-card" }),
                });
                await started;
                controller.enqueue({ type: "error", error: "stream failed 1" });
                controller.close();
              },
            }),
          };
        }
        return {
          stream: new ReadableStream<ModelPart>({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "error", error: `stream failed ${alwaysFailAttempt}` });
              controller.close();
            },
          }),
        };
      }

      if (text === "gated") {
        return {
          stream: new ReadableStream<ModelPart>({
            async start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({
                type: "tool-call",
                toolCallId: "gated-call-1",
                toolName: "gated_tool",
                input: JSON.stringify({ action: "deploy" }),
              });
              await new Promise((resolve) => setTimeout(resolve, 150));
              expect(getState().gatedRuns).toBe(0);
              controller.enqueue({ type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
              controller.close();
            },
          }),
        };
      }

      return {
        stream: new ReadableStream<ModelPart>({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "plain" });
            controller.enqueue({ type: "text-delta", id: "plain", delta: "ok" });
            controller.enqueue({ type: "text-end", id: "plain" });
            controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage });
            controller.close();
          },
        }),
      };
    },
  });

  const provider = new MockProviderV4({ languageModels: { "eager-mock": model } });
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
    taskQueue: "teve-eager-tools",
  });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  delete (globalThis as Record<symbol, unknown>)[stateKey];
  rmSync(root, { recursive: true, force: true });
});

test("eager tool starts executing before model stream finishes and never duplicates", async () => {
  const state = getState();
  state.fastCalls.length = 0;

  const events: SessionOutput[] = [];
  for await (const output of sendMessage(client, {
    agent: "eager",
    session: "overlap-session",
    text: "overlap",
    taskQueue: "teve-eager-tools",
  })) {
    if (output.type !== "text.delta") events.push(output);
  }

  expect(state.fastCalls).toEqual(["during-stream"]);
  expect(events.filter((e) => e.type === "tool.call")).toHaveLength(1);
  expect(events.filter((e) => e.type === "tool.result")).toEqual([
    { type: "tool.result", callId: "eager-overlap-1", tool: "fast_tool", output: { tag: "during-stream", ok: true } },
  ]);
  expect(events.at(-1)).toMatchObject({
    type: "turn.end",
    text: expect.stringContaining("during-stream"),
  });
});

test("interrupted eager stream settles started tools and informs retry with an interrupted-attempt note", async () => {
  const state = getState();
  state.sideEffects.length = 0;
  retryPrompts = [];

  const events: SessionOutput[] = [];
  for await (const output of sendMessage(client, {
    agent: "eager",
    session: "retry-session",
    text: "retry-settle",
    taskQueue: "teve-eager-tools",
  })) {
    if (output.type !== "text.delta") events.push(output);
  }

  expect(state.sideEffects).toEqual(["send-email"]);
  expect(retryPrompts).toHaveLength(2);
  expect(retryPrompts[1]).toContain("An infrastructure failure interrupted your previous attempt");
  expect(retryPrompts[1]).toContain("side_effect_tool");
  expect(retryPrompts[1]).toContain("send-email");
  expect(events.filter((e) => e.type === "tool.call")).toHaveLength(1);
  expect(events.filter((e) => e.type === "tool.result")).toEqual([
    { type: "tool.result", callId: "call_0", tool: "side_effect_tool", output: { action: "send-email", sent: true } },
  ]);
  expect(events.at(-1)).toMatchObject({
    type: "turn.end",
    text: "Saw interrupted note, not resending.",
  });
});

test("final failure after settled eager calls persists the interrupted-attempt note in session history", async () => {
  const state = getState();
  state.sideEffects.length = 0;

  const events: SessionOutput[] = [];
  for await (const output of sendMessage(client, {
    agent: "eager",
    session: "always-fail-session",
    text: "always-fail",
    taskQueue: "teve-eager-tools",
  })) {
    if (output.type !== "text.delta") events.push(output);
  }

  expect(state.sideEffects).toEqual(["charge-card"]);
  expect(events.at(-1)).toMatchObject({ type: "turn.error" });
  expect(events.filter((e) => e.type === "tool.result")).toEqual([
    { type: "tool.result", callId: "fail-se-1", tool: "side_effect_tool", output: { action: "charge-card", sent: true } },
  ]);
  const stored = await getMessages(client, { agent: "eager", session: "always-fail-session" });
  expect(JSON.stringify(stored)).toContain("charge-card");
  expect(JSON.stringify(stored)).toContain("An infrastructure failure interrupted your previous attempt");
});

test("approval-gated tools wait for stream completion and human approval instead of running eagerly", async () => {
  const state = getState();
  state.gatedRuns = 0;
  const auth = { authenticator: "test", principalType: "user" as const, principalId: "alice", attributes: {} };
  const ref = { agent: "eager", session: "gated-session" };

  const opening: SessionOutput[] = [];
  for await (const output of sendMessage(client, {
    ...ref,
    approvals: true,
    text: "gated",
    auth,
    taskQueue: "teve-eager-tools",
  })) {
    if (output.type !== "text.delta") opening.push(output);
  }
  expect(opening.at(-1)?.type).toBe("turn.paused");
  expect(state.gatedRuns).toBe(0);

  const [pending] = await pendingInteractions(client, ref, auth);
  expect(pending).toBeDefined();
  const offset = await sessionStreamOffset(client, ref);
  await respond(client, {
    ...ref,
    auth,
    answers: [{ interactionId: pending!.interactionId, optionId: "approve" }],
  });
  const resumed: SessionOutput[] = [];
  for await (const output of streamTurn(client, ref, offset)) {
    if (output.type !== "text.delta") resumed.push(output);
  }

  expect(state.gatedRuns).toBe(1);
  expect(resumed.at(-1)).toMatchObject({
    type: "turn.end",
    text: expect.stringContaining("deploy"),
  });
});

test("loader rejects invalid experimental.eagerToolExecution configurations", async () => {
  const badRoot = copyFixture();
  const badDir = path.join(badRoot, "agents", "bad-eager");
  mkdirSync(badDir, { recursive: true });
  writeFileSync(path.join(badDir, "instructions.md"), "Bad eager.");
  writeFileSync(
    path.join(badDir, "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "claude-sonnet-4-6",
  harness: "claude-code",
  experimental: { eagerToolExecution: true },
});`
  );
  try {
    const badRegistry = new AgentRegistry(badRoot);
    const errors = await badRegistry.load();
    expect(errors.join("\n")).toContain('"experimental.eagerToolExecution" requires the native harness.');
  } finally {
    rmSync(badRoot, { recursive: true, force: true });
  }
});
