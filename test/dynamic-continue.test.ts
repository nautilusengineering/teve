import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { expect, test } from "vitest";
import { sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { DEFAULT_TASK_QUEUE, DYNAMIC_FRAME_QUERY, SESSION_WORKFLOW, type SessionInput } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { createActivities } from "../src/activities.js";
import { createModelActivities, workflowBundlerOptions } from "../src/model-activity.js";
import { DYNAMIC_RUN_BYTES } from "../src/dynamic-state.js";
import { createMockProvider } from "./mock-model.js";
import { copyFixture } from "./helpers.js";

type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
const model = new MockLanguageModelV4({
  modelId: "continue-model",
  doStream: async ({ tools }) => {
    const name = tools?.[0]?.name;
    const parts: Part[] = [{ type: "stream-start", warnings: [] }];
    const reply = model.doStreamCalls.length > 2;
    if (name === "second" || reply) {
      parts.push(
        { type: "text-start", id: "answer" },
        { type: "text-delta", id: "answer", delta: reply ? "continued" : "settled" },
        { type: "text-end", id: "answer" },
      );
    }
    if (!reply && name) parts.push({ type: "tool-call", toolName: name, toolCallId: name, input: "{}" });
    parts.push({
      type: "finish",
      finishReason: { unified: reply ? "stop" : "tool-calls", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
    });
    return { stream: convertArrayToReadableStream(parts) };
  },
});

test("continue-as-new keeps the memo bank and discards the run's step snapshots", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("dynamic");
  const registry = new AgentRegistry(root);
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=35"],
    },
  });
  try {
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection,
      provider: new MockProviderV4({ languageModels: { "continue-model": model } }),
    });
    await worker.runUntil(async () => {
      const ref = { agent: "continued", session: "dynamic-replay" };
      const id = sessionWorkflowId(ref);
      const startedHandle = await environment.client.workflow.start(SESSION_WORKFLOW, {
        workflowId: id, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
      });
      const firstHandle = environment.client.workflow.getHandle(id, startedHandle.firstExecutionRunId);
      const turn = async (text: string) => {
        const outputs = [];
        for await (const event of sendMessage(environment.client, { ...ref, text })) outputs.push(event);
        return outputs;
      };
      const outputs = await turn("begin");
      expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "settled" });
      expect(outputs.filter((event) => event.type === "tool.result").map(({ tool }) => tool)).toEqual(["first", "second"]);

      const nextRun = async () => (await firstHandle.fetchHistory()).events?.at(-1)
        ?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
      await expect.poll(nextRun, { timeout: 15_000 }).toBeTruthy();
      const next = environment.client.workflow.getHandle(id, (await nextRun()) ?? undefined);
      const started = (await next.fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
      const carry = defaultPayloadConverter.fromPayload<SessionInput>(started!.input!.payloads![0]!);
      expect(Object.values(carry.carried?.dynamicMemos?.entries ?? {})).toEqual([1]);
      expect(Object.keys(carry.carried ?? {})).not.toContain("dynamicFrames");
      const firstHistory = await firstHandle.fetchHistory();
      const stepScheduled = firstHistory.events?.map(({ activityTaskScheduledEventAttributes: activity }) => activity)
        .find((activity) => activity?.activityType?.name === "resolveModelStep");
      const staleSnapshot = defaultPayloadConverter.fromPayload<string>(stepScheduled!.input!.payloads![2]!);
      await expect(next.query(DYNAMIC_FRAME_QUERY, staleSnapshot, "frame")).rejects.toThrow(/no longer available/);

      expect(await registry.load()).toEqual([]);
      expect((await turn("after continue")).at(-1)).toEqual({ type: "turn.end", text: "continued" });
      expect(model.doStreamCalls.map(({ prompt }) => prompt[0]?.content)).toEqual(Array(3).fill("Session memo: 1"));
      const state = globalThis as { continuedMemo?: number };
      expect(state.continuedMemo).toBe(1);

      if (process.env.TEVE_RECORD_DYNAMIC_HISTORY === "1") {
        for (const [index, history] of [firstHistory, await next.fetchHistory()].entries()) {
          writeFileSync(new URL(`./fixtures/histories/session-with-dynamic-steps-${index + 1}.json`, import.meta.url),
            historyToJSON(history));
        }
      }
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test("a run over the dynamic history budget finishes its turn and carries a large legacy conversation", async () => {
  const root = copyFixture("dynamic");
  const registry = new AgentRegistry(root);
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historySize.suggestContinueAsNew=49000000"],
    },
  });
  try {
    expect(await registry.load()).toEqual([]);
    const activities = createActivities(registry);
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: DEFAULT_TASK_QUEUE,
      workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)),
      bundlerOptions: workflowBundlerOptions,
      activities: {
        ...activities,
        ...createModelActivities(createMockProvider().provider),
        loadAgent: async (name: string, turn: Parameters<typeof activities.loadAgent>[1], snapshot: string) =>
          await activities.loadAgent(name, turn, snapshot, DYNAMIC_RUN_BYTES + 1),
      },
    });
    await worker.runUntil(async () => {
      const ref = { agent: "caps", session: "large-carry" };
      const id = sessionWorkflowId(ref);
      const started = await environment.client.workflow.start(SESSION_WORKFLOW, {
        workflowId: id, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
      });
      const first = environment.client.workflow.getHandle(id, started.firstExecutionRunId);
      const large = "x".repeat(1550 * 1024);
      const outputs = [];
      for await (const event of sendMessage(environment.client, { ...ref, text: "say done", context: [large] })) {
        outputs.push(event);
      }
      expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "done" });
      await expect.poll(async () => (await first.describe()).status.name, { timeout: 15_000 }).toBe("CONTINUED_AS_NEW");
      const next = environment.client.workflow.getHandle(id);
      const history = await next.fetchHistory();
      const input = history.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0];
      expect(defaultPayloadConverter.fromPayload<SessionInput>(input!).carried?.messages[0]?.content).toBe(large);
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
