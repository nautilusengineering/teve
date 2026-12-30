import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { sessionOperations } from "../src/channels/session.js";
import { sessionLineTranslator } from "../src/channels/session-lines.js";
import { cancelTurn, getMessages, sendMessage, sessionWorkflowId, streamTurn } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  compactCursor,
  createHookLineTranslator,
  type HookCheckpoint,
  readHook,
  runHookLinesSegment,
  runTurnHooksSegment,
} from "../src/hooks/runtime.js";
import { CLEAR_UPDATE, DEFAULT_TASK_QUEUE, EVENTS_QUERY, type EventsPage, EVENTS_TOPIC, MODEL_RESTART, MODEL_TOPIC, READ_FROM_QUERY, type ReadFrom } from "../src/types.js";
import { conversationOf } from "../src/vendor/eve/client/index.js";
import type { SessionStreamEvent } from "../src/vendor/eve/protocol/session-event.js";
import { createStreamChecker, data as dataRows, latestData, reply as replyParts, type StoredLine } from "../src/vendor/eve/public/events/index.js";
import { defineHook, type HookContext } from "../src/vendor/eve/public/hooks/index.js";
import { emptySessionView } from "../src/vendor/eve/protocol/session-projection/fold.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const encoder = new TextEncoder();
const encodePart = (part: unknown) => encoder.encode(JSON.stringify(part));

const ALICE = {
  attributes: {},
  authenticator: "test",
  issuer: "test",
  principalId: "alice",
  principalType: "user" as const,
};

const BOB = { ...ALICE, principalId: "bob" };

async function waitFor(predicate: () => boolean, timeoutMs = 20_000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("hooks unit", () => {
  test("defineHook and readHook validate hook definitions and event keys", () => {
    const valid = defineHook({
      events: {
        "*": () => undefined,
        "turn.settled": () => undefined,
      },
    });
    expect(readHook("agent/hooks/audit.ts", "audit", valid)).toMatchObject({ slug: "audit" });
    expect(() => readHook("agent/hooks/bad.ts", "bad", null)).toThrow(/takes an object with events handlers/);
    expect(() => readHook("agent/hooks/bad.ts", "bad", { events: {}, extra: true })).toThrow(/unknown key/);
    expect(() => readHook("agent/hooks/bad.ts", "bad", { events: { "nope.event": () => undefined } })).toThrow(
      /unknown hook event "nope\.event"/,
    );
    expect(() => readHook("agent/hooks/bad.ts", "bad", { events: { "turn.settled": 42 } })).toThrow(/must be a function/);
  });

  test("AgentRegistry discovers nested hooks in sorted slug order and isolates subagents", async () => {
    const root = copyFixture();
    try {
      const hooksDir = path.join(root, "agents/weather/agent/hooks");
      mkdirSync(path.join(hooksDir, "auth"), { recursive: true });
      writeFileSync(
        path.join(hooksDir, "z-last.ts"),
        `import { defineHook } from "@nautilusengineering/teve/hooks"; export default defineHook({ events: { "turn.settled": () => {} } });`,
      );
      writeFileSync(
        path.join(hooksDir, "auth/a-first.ts"),
        `import { defineHook } from "@nautilusengineering/teve/hooks"; export default defineHook({ events: { "turn.started": () => {} } });`,
      );
      writeFileSync(path.join(hooksDir, "ignored.test.ts"), "throw new Error('should not load');");

      const subDir = path.join(root, "agents/weather/agent/subagents/helper");
      mkdirSync(path.join(subDir, "hooks"), { recursive: true });
      writeFileSync(path.join(subDir, "agent.ts"), 'export default { model: "mock", description: "Helper subagent" };');
      writeFileSync(
        path.join(subDir, "hooks/sub-only.ts"),
        `import { defineHook } from "@nautilusengineering/teve/hooks"; export default defineHook({ events: { "usage.recorded": () => {} } });`,
      );

      const registry = new AgentRegistry(root);
      expect(await registry.load()).toEqual([]);

      const parent = registry.get("weather");
      expect(parent.hooks.map((hook) => hook.slug)).toEqual(["auth/a-first", "z-last"]);
      expect(parent.manifest.hooks).toEqual({
        slugs: ["auth/a-first", "z-last"],
        events: ["turn.started", "turn.settled"],
      });

      const sub = registry.get("weather/subagents/helper");
      expect(sub.hooks.map((hook) => hook.slug)).toEqual(["sub-only"]);
      expect(sub.manifest.hooks).toEqual({
        slugs: ["sub-only"],
        events: ["usage.recorded"],
      });

      writeFileSync(path.join(hooksDir, "notes.md"), "not a module");
      const bad = new AgentRegistry(root);
      expect((await bad.load())[0]).toMatch(/a hook must be a module/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("hook translator emits valid eve lines with zero StreamChecker violations", () => {
    const tables = emptySessionView();
    const translator = createHookLineTranslator({
      agent: "weather",
      sessionId: "teve:weather:s1",
      turnId: "turn_0",
      turns: 0,
      model: "mock",
      channel: { name: "eve", kind: "http", metadata: {} },
      auth: { current: ALICE, initiator: ALICE },
      tables,
      sessionStarted: false,
      cleared: false,
    });
    const checker = createStreamChecker();
    let position = 0;
    const allLines: StoredLine[] = [];
    const check = (line: StoredLine) => {
      allLines.push(line);
      expect(checker.check(line, position++)).toEqual([]);
    };

    const items = [
      { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "weather in Paris", at: 1000 } },
      { topic: MODEL_TOPIC, offset: 1, data: encodePart({ type: "reasoning-delta", id: "r1", delta: "checking" }) },
      {
        topic: MODEL_TOPIC,
        offset: 2,
        data: encodePart({
          type: "finish",
          finishReason: { unified: "tool-calls" },
          usage: { inputTokens: { total: 42, cacheRead: 10, cacheWrite: 2 }, outputTokens: { total: 8 } },
        }),
      },
      { topic: EVENTS_TOPIC, offset: 3, data: { type: "tool.call", callId: "c1", tool: "get_weather", input: { city: "Paris" }, at: 1100 } },
      { topic: EVENTS_TOPIC, offset: 4, data: { type: "tool.result", callId: "c1", output: { temp: 18 }, at: 1200 } },
      { topic: MODEL_TOPIC, offset: 5, data: encodePart({ type: "text-delta", id: "t1", delta: "It is 18C." }) },
      {
        topic: MODEL_TOPIC,
        offset: 6,
        data: encodePart({
          type: "finish",
          finishReason: { unified: "stop" },
          usage: { inputTokens: { total: 80, cacheRead: 40, cacheWrite: 0 }, outputTokens: { total: 12 } },
        }),
      },
      { topic: EVENTS_TOPIC, offset: 7, data: { type: "turn.end", text: "It is 18C.", at: 1300 } },
    ];

    for (const item of items) {
      for (const line of translator.translateItem(item).lines) check(line as StoredLine);
    }
    const facts = allLines.flatMap((line) => ("facts" in line ? line.facts : []));
    expect(facts.filter((fact) => (fact as { type: string }).type === "usage.recorded")).toHaveLength(2);
    expect(facts.some((fact) => (fact as { type: string }).type === "session.started")).toBe(true);
    expect(facts.some((fact) => (fact as { type: string }).type === "turn.settled")).toBe(true);
  });

  test("a model call that starts over abandons its run, and the retry runs anew with the next attempt", () => {
    const tables = emptySessionView();
    const translator = createHookLineTranslator({
      agent: "weather",
      sessionId: "teve:weather:s1",
      turnId: "turn_0",
      turns: 0,
      model: "mock",
      channel: { name: "eve", kind: "http", metadata: {} },
      auth: { current: ALICE, initiator: ALICE },
      tables,
      sessionStarted: false,
      cleared: false,
    });
    const checker = createStreamChecker();
    const lines: StoredLine[] = [];
    const model = (part: unknown) => ({ topic: MODEL_TOPIC, data: encodePart(part) });
    const finish = (unified: string) => model({ type: "finish", finishReason: { unified }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
    const items = [
      { topic: EVENTS_TOPIC, data: { type: "message.user", id: "m1", text: "weather in Paris", at: 1000 } },
      model({ type: "reasoning-delta", id: "r1", delta: "checking" }),
      model({ type: "text-delta", id: "t1", delta: "Let me " }),
      model({ type: "text-delta", id: "t2", delta: "It is " }),
      model({ type: MODEL_RESTART }),
      model({ type: "reasoning-delta", id: "r9", delta: "looking" }),
      model({ type: "text-delta", id: "t9", delta: "Looking it up." }),
      finish("tool-calls"),
      model({ type: "error", error: "The connection reset." }),
      model({ type: MODEL_RESTART }),
      model({ type: "reasoning-delta", id: "r9", delta: "looking again" }),
      model({ type: "text-delta", id: "t9", delta: "Looking it up again." }),
      finish("tool-calls"),
      { topic: EVENTS_TOPIC, data: { type: "tool.call", callId: "c1", tool: "get_weather", input: { city: "Paris" }, at: 1100 } },
      { topic: EVENTS_TOPIC, data: { type: "tool.result", callId: "c1", output: { temp: 18 }, at: 1200 } },
      model({ type: "text-delta", id: "t1", delta: "It is 18C." }),
      finish("stop"),
      { topic: EVENTS_TOPIC, data: { type: "turn.end", text: "It is 18C.", at: 1300 } },
    ];
    for (const [offset, item] of items.entries()) {
      for (const line of translator.translateItem({ ...item, offset }).lines) {
        expect(checker.check(line as StoredLine, lines.length)).toEqual([]);
        lines.push(line as StoredLine);
      }
    }

    const facts = lines.flatMap((line) => ("facts" in line ? line.facts : [])) as { type: string; data: Record<string, unknown> }[];
    const of = (type: string) => facts.filter((fact) => fact.type === type).map(({ data }) => data);
    expect(of("model.started").map(({ runId, attempt }) => [runId, attempt])).toEqual([
      ["turn_0:run_0", 0], ["turn_0:run_1", 1], ["turn_0:run_2", 2], ["turn_0:run_3", 0],
    ]);
    expect(of("model.settled").map(({ runId, outcome, finishReason }) => [runId, outcome, finishReason])).toEqual([
      ["turn_0:run_0", "abandoned", undefined],
      ["turn_0:run_1", "abandoned", undefined],
      ["turn_0:run_2", "completed", "tool-calls"],
      ["turn_0:run_3", "completed", "stop"],
    ]);
    expect(of("usage.recorded")).toHaveLength(2);
    expect(of("content.completed").map(({ partId, kind, value }) => [partId, kind, value])).toEqual([
      ["turn_0:2:r:r9", "reasoning", "looking again"],
      ["turn_0:2:t9", "text", "Looking it up again."],
      ["turn_0:3:t1", "text", "It is 18C."],
    ]);
  });

  test("post-settlement guard, empty ctx.continue, throw-after-cancel, and cursor compaction", async () => {
    let leaked: HookContext | undefined;
    const errors: unknown[] = [];
    const hookA = readHook(
      "agent/hooks/a.ts",
      "a",
      defineHook({
        events: {
          "turn.started": (_event, ctx) => {
            leaked = ctx;
            ctx.cancel("should be discarded on throw");
            throw new Error("handler boom");
          },
        },
      }),
    );
    const opening = await runHookLinesSegment(
      [hookA],
      "teve:weather:unit",
      null,
      {
        kind: "opening",
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        now: Date.now(),
        cursor: { offset: 0, line: 0, turns: 0, events: ["turn.started"] },
        deliveries: [{ id: "m1", text: "hello", auth: ALICE }],
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
        afterOffset: 1,
      },
      new AbortController().signal,
    );
    expect(opening.cancel).toBeUndefined();
    expect(opening.error).toEqual({ hook: "a", message: "handler boom" });
    expect(() => leaked?.cancel()).toThrow(/after its handler settled/);
    expect(() => leaked?.end()).toThrow(/after its handler settled/);
    await expect(leaked?.memo("k", () => 1)).rejects.toThrow(/ctx\.memo is only available/);

    const hookEmpty = readHook(
      "agent/hooks/empty.ts",
      "empty",
      defineHook({
        events: {
          "turn.settled": (_event, ctx) => {
            try {
              ctx.continue("   ");
            } catch (error) {
              errors.push(error);
            }
          },
        },
      }),
    );
    async function* singleTurn() {
      yield { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "hi", at: 1000 } };
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "turn.end", text: "ok", at: 1100 } };
    }
    await runTurnHooksSegment(
      [hookEmpty],
      "teve:weather:unit2",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: { offset: 0, line: 0, turns: 0, events: ["turn.settled"] },
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      singleTurn(),
      { abortSignal: new AbortController().signal },
    );
    expect(errors[0]).toBeInstanceOf(TypeError);

    const big = compactCursor({
      offset: 10,
      line: 10,
      turns: 1,
      events: ["*"],
      tables: {
        position: 10,
        session: { status: "open", turnCount: 1 },
        usage: { byKind: {}, total: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
        calls: { c1: { status: "settled", output: "x".repeat(60_000) } },
        parts: {},
        turns: {},
        deliveries: {},
        interactions: {},
        responses: {},
        runs: {},
        tasks: {},
        children: {},
        changes: {},
      },
    });
    expect(Buffer.byteLength(JSON.stringify(big.tables))).toBeLessThanOrEqual(48 * 1024);
  });

  test("retains conditional ctx.memo entries across events, halts on abort, preserves cancelled text, and admits clear once", async () => {
    let memoRuns = 0;
    const seenMemo: number[] = [];
    const memoHook = readHook(
      "agent/hooks/memo.ts",
      "memo",
      defineHook({
        events: {
          "*": async (event, ctx) => {
            if (event.type === "call.settled" || event.type === "turn.settled") {
              const value = await ctx.memo("cfg", () => ({ run: ++memoRuns }));
              seenMemo.push(value.run);
            }
          },
        },
      }),
    );
    async function* toolTurn() {
      yield { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "go", at: 1000 } };
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "tool.call", callId: "c1", tool: "ping", input: {}, at: 1010 } };
      yield { topic: EVENTS_TOPIC, offset: 2, data: { type: "tool.result", callId: "c1", output: { ok: true }, at: 1020 } };
      yield { topic: EVENTS_TOPIC, offset: 3, data: { type: "turn.end", text: "done", at: 1030 } };
    }
    await runTurnHooksSegment(
      [memoHook],
      "teve:weather:memo",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: { offset: 0, line: 0, turns: 0, events: ["*"] },
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      toolTurn(),
      { abortSignal: new AbortController().signal },
    );
    expect(memoRuns).toBe(1);
    expect(seenMemo).toEqual([1, 1]);

    const abortController = new AbortController();
    const seenAfterAbort: string[] = [];
    const actions: unknown[] = [];
    const abortHook = readHook(
      "agent/hooks/abort.ts",
      "abort",
      defineHook({
        events: {
          "*": (event, ctx) => {
            seenAfterAbort.push(event.type);
            if (event.type === "turn.started") {
              abortController.abort();
              ctx.cancel("should not signal after abort");
            }
          },
        },
      }),
    );
    async function* twoItems() {
      yield { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "hi", at: 1000 } };
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "turn.end", text: "bye", at: 1010 } };
    }
    await expect(
      runTurnHooksSegment(
        [abortHook],
        "teve:weather:abort",
        null,
        {
          agent: "weather",
          turnId: "turn_0",
          sequence: 0,
          cursor: { offset: 0, line: 0, turns: 0, events: ["*"] },
          auth: { current: ALICE, initiator: ALICE },
          model: "mock",
        },
        twoItems(),
        { abortSignal: abortController.signal, onAction: (action) => void actions.push(action) },
      ),
    ).rejects.toThrow(/aborted/i);
    expect(seenAfterAbort).toEqual(["session.started", "delivery.admitted", "turn.started"]);
    expect(actions).toEqual([]);

    const resumedEvents: string[] = [];
    const resumeHook = readHook(
      "agent/hooks/resume.ts",
      "resume",
      defineHook({
        events: {
          "*": (event) => {
            resumedEvents.push(event.type);
          },
        },
      }),
    );
    let lastCheckpoint: Parameters<NonNullable<Parameters<typeof runTurnHooksSegment>[5]["checkpoint"]>>[0] | undefined;
    async function* truncatedStream() {
      yield { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "hi", at: 1000 } };
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "tool.call", callId: "c1", tool: "ping", input: {}, at: 1010 } };
    }
    await expect(
      runTurnHooksSegment(
        [resumeHook],
        "teve:weather:resume",
        null,
        {
          agent: "weather",
          turnId: "turn_0",
          sequence: 0,
          cursor: { offset: 0, line: 0, turns: 0, events: ["*"] },
          auth: { current: ALICE, initiator: ALICE },
          model: "mock",
        },
        truncatedStream(),
        {
          abortSignal: new AbortController().signal,
          checkpoint: (state) => {
            lastCheckpoint = state;
          },
        },
      ),
    ).rejects.toThrow(/before the turn settled/);
    expect(lastCheckpoint?.cursor.offset).toBe(2);

    async function* remainingStream() {
      yield { topic: EVENTS_TOPIC, offset: 2, data: { type: "tool.result", callId: "c1", output: { ok: true }, at: 1020 } };
      yield { topic: EVENTS_TOPIC, offset: 3, data: { type: "turn.end", text: "done", at: 1030 } };
    }
    const resumed = await runTurnHooksSegment(
      [resumeHook],
      "teve:weather:resume",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: { offset: 0, line: 0, turns: 0, events: ["*"] },
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      remainingStream(),
      { abortSignal: new AbortController().signal, prior: lastCheckpoint },
    );
    expect(resumed.cursor.offset).toBe(4);
    expect(resumedEvents).toEqual([
      "session.started",
      "delivery.admitted",
      "turn.started",
      "delivery.consumed",
      "call.requested",
      "call.started",
      "call.settled",
      "content.completed",
      "turn.settled",
      "delivery.settled",
    ]);

    const admittedClears: string[] = [];
    let cancelledReply: readonly unknown[] = [];
    const checker = createStreamChecker();
    let checkPos = 0;
    const cancelClearTables = emptySessionView();
    const cancelClearTranslator = createHookLineTranslator({
      agent: "weather",
      sessionId: "teve:weather:clear-turn",
      turnId: "turn_0",
      turns: 0,
      model: "mock",
      channel: null,
      auth: { current: ALICE, initiator: ALICE },
      tables: cancelClearTables,
      sessionStarted: false,
      cleared: false,
    });
    const cancelItems = [
      { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "m1", text: "stream", at: 1000 } },
      { topic: MODEL_TOPIC, offset: 1, data: encodePart({ type: "reasoning-delta", id: "r1", delta: "thinking" }) },
      { topic: MODEL_TOPIC, offset: 2, data: encodePart({ type: "text-delta", id: "t1", delta: "partial answer" }) },
      { topic: EVENTS_TOPIC, offset: 3, data: { type: "turn.cancelled", id: "clear-1", clear: true as const, at: 1100 } },
    ];
    for (const item of cancelItems) {
      for (const line of cancelClearTranslator.translateItem(item).lines) {
        expect(checker.check(line as StoredLine, checkPos++)).toEqual([]);
      }
    }

    const clearHook = readHook(
      "agent/hooks/clear-check.ts",
      "clear-check",
      defineHook({
        events: {
          "delivery.admitted": (event) => {
            if (event.data.deliveryId === "clear-1") admittedClears.push(event.data.deliveryId);
          },
          "turn.settled": (event, ctx) => {
            cancelledReply = replyParts(ctx.view, event.data.turnId);
          },
        },
      }),
    );
    async function* cancelledStream() {
      for (const item of cancelItems) yield item;
    }
    const turnResult = await runTurnHooksSegment(
      [clearHook],
      "teve:weather:clear-turn",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: { offset: 0, line: 0, turns: 0, events: ["delivery.admitted", "turn.settled", "context.settled"] },
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      cancelledStream(),
      { abortSignal: new AbortController().signal },
    );
    expect(cancelledReply).toEqual([
      expect.objectContaining({ kind: "text", value: "partial answer", interrupted: true }),
    ]);
    await runHookLinesSegment(
      [clearHook],
      "teve:weather:clear-turn",
      null,
      {
        kind: "clear",
        agent: "weather",
        changeId: "clear-1",
        now: 1200,
        afterOffset: 6,
        cursor: turnResult.cursor,
        auth: { current: ALICE, initiator: ALICE },
      },
      new AbortController().signal,
    );
    expect(admittedClears).toEqual(["clear-1"]);
  });

  test("ctx.emitData validates arguments, enforces bounds, and rejects post-settlement calls", async () => {
    let staleCtx: HookContext<"turn.settled"> | undefined;
    const errors: string[] = [];
    const hook = readHook(
      "agent/hooks/validate-data.ts",
      "validate-data",
      defineHook({
        events: {
          "delivery.admitted": (_event, ctx) => {
            ctx.emitData("session.default", { ok: true });
            ctx.emitData("turn.override", { ok: true }, { scope: "turn" });
          },
          "context.settled": (_event, ctx) => {
            ctx.emitData("after.clear", true, { scope: "session" });
            try {
              ctx.emitData("bad.clear", true, { scope: "turn" });
            } catch (error) {
              errors.push((error as Error).message);
            }
          },
          "session.ended": (_event, ctx) => {
            ctx.emitData("ignored.on.end", true);
          },
          "turn.settled": (_event, ctx) => {
            staleCtx = ctx;
            const badCalls: Array<() => void> = [
              () => ctx.emitData("", { ok: true }),
              () => ctx.emitData("k", { ok: true }, { id: "" }),
              () => ctx.emitData("k", { ok: true }, { scope: "bogus" as "session" }),
              () => ctx.emitData("k", { ok: true }, [] as unknown as { id: string }),
              () => ctx.emitData("k", Number.NaN as unknown as number),
              () => ctx.emitData("k", "x".repeat(16 * 1024)),
            ];
            for (const call of badCalls) {
              try {
                call();
              } catch (error) {
                errors.push((error as Error).message);
              }
            }
            ctx.emitData("inherited.turn", { step: 1 });
            ctx.emitData("explicit.session", { step: 2 }, { id: "s1", scope: "session" });
          },
        },
      }),
    );

    const opening = await runHookLinesSegment(
      [hook],
      "teve:weather:emit-1",
      null,
      {
        kind: "opening",
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        now: 1000,
        model: "mock",
        deliveries: [{ id: "d1", text: "hi", auth: ALICE }],
        afterOffset: 1,
        cursor: { offset: 0, line: 0, turns: 0, events: ["delivery.admitted", "turn.settled", "context.settled", "session.ended"] },
        auth: { current: ALICE, initiator: ALICE },
      },
      new AbortController().signal,
    );
    expect(opening.emittedData).toEqual([
      { kind: "session.default", value: { ok: true } },
      { kind: "turn.override", value: { ok: true }, scope: { turnId: "turn_0" } },
    ]);

    async function* turnItems() {
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "turn.end", text: "done", at: 1100 } };
    }
    const settled = await runTurnHooksSegment(
      [hook],
      "teve:weather:emit-1",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: opening.cursor,
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      turnItems(),
      { abortSignal: new AbortController().signal },
    );
    expect(settled.emittedData).toEqual([
      { kind: "inherited.turn", value: { step: 1 }, scope: { turnId: "turn_0" } },
      { kind: "explicit.session", id: "s1", value: { step: 2 } },
    ]);
    expect(() => staleCtx?.emitData("late", true)).toThrow(/after its handler settled/);

    const cleared = await runHookLinesSegment(
      [hook],
      "teve:weather:emit-1",
      null,
      {
        kind: "clear",
        agent: "weather",
        changeId: "c1",
        now: 1200,
        afterOffset: 2,
        cursor: settled.cursor,
        auth: { current: ALICE, initiator: ALICE },
      },
      new AbortController().signal,
    );
    expect(cleared.emittedData).toEqual([{ kind: "after.clear", value: true }]);

    const ended = await runHookLinesSegment(
      [hook],
      "teve:weather:emit-1",
      null,
      {
        kind: "session.ended",
        agent: "weather",
        now: 1300,
        outcome: "completed",
        cursor: cleared.cursor,
        auth: { current: ALICE, initiator: ALICE },
      },
      new AbortController().signal,
    );
    expect(ended.emittedData).toBeUndefined();

    expect(errors).toEqual([
      expect.stringMatching(/empty kind/),
      expect.stringMatching(/empty id/),
      expect.stringMatching(/invalid scope/),
      expect.stringMatching(/invalid options/),
      expect.stringMatching(/plain JSON/),
      expect.stringMatching(/16 KiB item limit/),
      expect.stringMatching(/scope "turn" outside a turn/),
    ]);
  });

  test("ctx.emitData enforces item-count and total-byte caps, discards on throw, checkpoints, and updates ctx.view", async () => {
    const capErrors: string[] = [];
    const seenInView: unknown[] = [];
    const manyHook = readHook(
      "agent/hooks/caps.ts",
      "caps",
      defineHook({
        events: {
          "session.started": (_event, ctx) => {
            for (let i = 0; i < 64; i += 1) ctx.emitData("k", i);
            try {
              ctx.emitData("k", 64);
            } catch (error) {
              capErrors.push((error as Error).message);
            }
          },
        },
      }),
    );
    const bytesHook = readHook(
      "agent/hooks/bytes.ts",
      "bytes",
      defineHook({
        events: {
          "session.started": (_event, ctx) => {
            const chunk = "a".repeat(15 * 1024);
            for (let i = 0; i < 8; i += 1) ctx.emitData("big", chunk);
            try {
              ctx.emitData("big", chunk);
            } catch (error) {
              capErrors.push((error as Error).message);
            }
          },
        },
      }),
    );
    for (const h of [manyHook, bytesHook]) {
      await runHookLinesSegment(
        [h],
        "teve:weather:caps",
        null,
        {
          kind: "opening",
          agent: "weather",
          turnId: "turn_0",
          sequence: 0,
          now: 1000,
          model: "mock",
          deliveries: [{ id: "d1", text: "hi", auth: ALICE }],
          afterOffset: 1,
          cursor: { offset: 0, line: 0, turns: 0, events: ["session.started"] },
          auth: { current: ALICE, initiator: ALICE },
        },
        new AbortController().signal,
      );
    }
    expect(capErrors).toEqual([
      expect.stringMatching(/64-item limit/),
      expect.stringMatching(/128 KiB total limit/),
    ]);

    const goodHook = readHook(
      "agent/hooks/a-good.ts",
      "a-good",
      defineHook({
        events: {
          "turn.started": (_event, ctx) => {
            ctx.emitData("status", "started", { id: "s" });
          },
          "turn.settled": (event, ctx) => {
            seenInView.push(latestData(ctx.view, "status", { turnId: event.data.turnId }));
            ctx.emitData("status", "done", { id: "s" });
          },
        },
      }),
    );
    const throwHook = readHook(
      "agent/hooks/b-throw.ts",
      "b-throw",
      defineHook({
        events: {
          "turn.settled": (_event, ctx) => {
            ctx.emitData("status", "dropped", { id: "s" });
            throw new Error("boom");
          },
        },
      }),
    );

    const checkpoints: HookCheckpoint[] = [];
    async function* firstPart() {
      yield { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "d1", text: "hi", at: 1000 } };
      yield { topic: EVENTS_TOPIC, offset: 1, data: { type: "data.emitted", kind: "ignored", value: 1, at: 1050 } };
    }
    await expect(
      runTurnHooksSegment(
        [goodHook, throwHook],
        "teve:weather:cp",
        null,
        {
          agent: "weather",
          turnId: "turn_0",
          sequence: 0,
          cursor: { offset: 0, line: 0, turns: 0, events: ["turn.started", "turn.settled"] },
          auth: { current: ALICE, initiator: ALICE },
          model: "mock",
        },
        firstPart(),
        {
          abortSignal: new AbortController().signal,
          checkpoint: (state) => checkpoints.push(structuredClone(state)),
        },
      ),
    ).rejects.toThrow(/ended before the turn settled/);

    const lastCheckpoint = checkpoints.at(-1)!;
    expect(lastCheckpoint.emittedData).toEqual([
      { kind: "status", id: "s", value: "started", scope: { turnId: "turn_0" } },
    ]);

    async function* secondPart() {
      yield { topic: EVENTS_TOPIC, offset: 2, data: { type: "turn.end", text: "ok", at: 1100 } };
    }
    const resumed = await runTurnHooksSegment(
      [goodHook, throwHook],
      "teve:weather:cp",
      null,
      {
        agent: "weather",
        turnId: "turn_0",
        sequence: 0,
        cursor: { offset: 0, line: 0, turns: 0, events: ["turn.started", "turn.settled"] },
        auth: { current: ALICE, initiator: ALICE },
        model: "mock",
      },
      secondPart(),
      { abortSignal: new AbortController().signal, prior: lastCheckpoint },
    );
    expect(seenInView).toEqual(["started"]);
    expect(resumed.emittedData).toEqual([
      { kind: "status", id: "s", value: "started", scope: { turnId: "turn_0" } },
      { kind: "status", id: "s", value: "done", scope: { turnId: "turn_0" } },
    ]);
    expect(resumed.error).toEqual({ hook: "b-throw", message: "boom", duringTurn: false });

    const lineOf = sessionLineTranslator("s1");
    const checker = createStreamChecker();
    const streamEvents: SessionStreamEvent[] = [];
    let pos = 0;
    const startedAt = new Date(900).toISOString();
    expect(checker.check({ at: startedAt, facts: [{ type: "session.started", data: {} }] }, pos)).toEqual([]);
    streamEvents.push({
      type: "session.started",
      data: {},
      meta: { at: startedAt, endOfLine: true, position: { line: pos, index: 0 } },
    });
    pos += 1;
    const rawItems = [
      { topic: EVENTS_TOPIC, offset: 0, data: { type: "message.user", id: "d1", text: "hi", at: 1000 } },
      { topic: EVENTS_TOPIC, offset: 1, data: { type: "data.emitted", kind: "status", id: "s", value: "started", scope: { turnId: "turn_0" }, at: 1050 } },
      { topic: EVENTS_TOPIC, offset: 2, data: { type: "turn.end", text: "ok", at: 1100 } },
      { topic: EVENTS_TOPIC, offset: 3, data: { type: "data.emitted", kind: "follow_ups", value: ["next?"], scope: { turnId: "turn_0" }, at: 1200 } },
      { topic: EVENTS_TOPIC, offset: 4, data: { type: "data.emitted", kind: "status", id: "s", value: "done", scope: { turnId: "turn_0" }, at: 1200 } },
    ];
    for (const item of rawItems) {
      const line = lineOf(item);
      if (line === undefined) continue;
      expect(checker.check(line as StoredLine, pos)).toEqual([]);
      if ("facts" in line) {
        line.facts.forEach((fact, index) => {
          streamEvents.push({
            ...fact,
            meta: { at: line.at, endOfLine: index === line.facts.length - 1, position: { line: pos, index } },
          });
        });
      }
      pos += 1;
    }
    const conversation = conversationOf(streamEvents);
    const assistant = conversation.messages.find((message) => message.role === "assistant")!;
    expect(assistant.parts.filter((part) => part.type === "data")).toEqual([
      expect.objectContaining({ type: "data", kind: "status", id: "s", value: "done" }),
      expect.objectContaining({ type: "data", kind: "follow_ups", value: ["next?"] }),
    ]);
    expect(dataRows(conversation.view, { turnId: "turn_0" }).map((row) => [row.kind, row.value])).toEqual([
      ["status", "done"],
      ["follow_ups", ["next?"]],
    ]);
  });
});

describe("hooks Temporal integration", () => {
  const mock = createMockProvider();
  let root: string;
  let environment: TestWorkflowEnvironment;
  let worker: Worker;
  let registry: AgentRegistry;
  let running: Promise<void>;

  // Shared in-process log map accessed by test fixture hooks via globalThis.
  type HookLog = Record<string, unknown[]>;
  const logs: HookLog = ((globalThis as { __teveHookTestLogs?: HookLog }).__teveHookTestLogs = {});

  async function runTurn(options: Parameters<typeof sendMessage>[1]) {
    const out: unknown[] = [];
    for await (const event of sendMessage(environment.client, options)) out.push(event);
    return out.at(-1);
  }

  function writeAgent(name: string, hooks: Record<string, string>) {
    const dir = path.join(root, "agents", name);
    mkdirSync(path.join(dir, "hooks"), { recursive: true });
    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock" };');
    writeFileSync(path.join(dir, "instructions.md"), "You are a test agent.");
    if (name === "observer") {
      mkdirSync(path.join(dir, "tools"), { recursive: true });
      writeFileSync(
        path.join(dir, "tools/get_weather.ts"),
        `export default { description: "Weather", inputSchema: { type: "object", properties: { city: { type: "string" } } }, execute: ({ city }: { city: string }) => ({ city, temp: 21 }) };`,
      );
      writeFileSync(
        path.join(dir, "tools/hold.ts"),
        `export default { description: "Hold until the turn is cancelled.", inputSchema: { type: "object", properties: {} }, execute: (_input: unknown, { abortSignal }: { abortSignal: AbortSignal }) => new Promise((resolve) => { const timer = setTimeout(() => resolve("held"), 30_000); abortSignal.addEventListener("abort", () => { clearTimeout(timer); resolve("stopped"); }, { once: true }); }) };`,
      );
    }
    for (const [slug, code] of Object.entries(hooks)) {
      const target = path.join(dir, "hooks", `${slug}.ts`);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, code);
    }
  }

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    root = copyFixture();

    writeAgent("observer", {
      persist: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        import { calls, reply, usage } from "@nautilusengineering/teve/events";
        const log = (k: string, v: unknown) => {
          const store = (globalThis as any).__teveHookTestLogs;
          (store[k] ??= []).push(v);
        };
        let memoCalls = 0;
        export default defineHook({
          events: {
            "content.delta": (event, ctx) => {
              log(ctx.session.id + ":deltas", event.data.delta);
            },
            "usage.recorded": (event, ctx) => {
              log(ctx.session.id + ":usage", event.data.usage);
            },
            "*": async (event, ctx) => {
              const cached = await ctx.memo("once", () => ({ run: ++memoCalls }));
              const data = event.data as { turnId?: string; deliveryId?: string; outcome?: string } | undefined;
              log(ctx.session.id + ":facts", {
                type: event.type,
                turnId: data?.turnId,
                deliveryId: data?.deliveryId,
                outcome: data?.outcome,
                line: ctx.position.line,
                index: ctx.position.index,
                idempotencyKey: ctx.occurrence.idempotencyKey,
                memo: cached,
              });
            },
            "turn.settled": (event, ctx) => {
              log(ctx.session.id + ":settled", {
                outcome: event.data.outcome,
                turnId: event.data.turnId,
                reply: reply(ctx.view, event.data.turnId).map((p) => p.value),
                tools: calls(ctx.view, { turnId: event.data.turnId }).map((c) => c.name),
                usage: usage(ctx.view).total,
                error: event.data.error,
              });
            },
          },
        });
      `,
    });

    writeAgent("reply-gate", {
      guard: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        export default defineHook({
          events: {
            "delivery.admitted": ({ data }, ctx) => {
              if (!data.reply) return;
              const logs = (globalThis as any).__teveHookTestLogs;
              (logs[ctx.session.id] ??= []).push({ principal: data.principal, ...ctx.session.auth });
              if (data.deliveryId === "blocked") ctx.cancel("withdrawn");
            },
            "delivery.consumed": ({ data }) => {
              if (data.deliveryId === "failed") throw new Error("audit unavailable");
            },
          },
        });
      `,
    });

    writeAgent("redirector", {
      guard: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => {
          const store = (globalThis as any).__teveHookTestLogs;
          (store[k] ??= []).push(v);
        };
        const seen = new Set<string>();
        export default defineHook({
          events: {
            "turn.started": (_event, ctx) => {
              if (!seen.has(ctx.session.id)) {
                seen.add(ctx.session.id);
                ctx.cancel("blocked by guard");
              }
            },
            "turn.settled": (event, ctx) => {
              log(ctx.session.id + ":turns", { outcome: event.data.outcome, cause: event.data.cause });
              if (event.data.outcome === "cancelled") {
                log(ctx.session.id + ":guardContinue", ctx.continue("say redirected by guard"));
              }
            },
          },
        });
      `,
      other: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => {
          const store = (globalThis as any).__teveHookTestLogs;
          (store[k] ??= []).push(v);
        };
        export default defineHook({
          events: {
            "turn.settled": (event, ctx) => {
              if (event.data.outcome === "cancelled") {
                log(ctx.session.id + ":otherContinue", ctx.continue("should be refused"));
              }
            },
          },
        });
      `,
    });

    writeAgent("merger", {
      a: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        const done = new Set<string>();
        export default defineHook({
          events: {
            "delivery.admitted": (event, ctx) => {
              log(ctx.session.id + ":admitted", { source: event.data.source, principal: event.data.principal?.id ?? null });
            },
            "turn.settled": (event, ctx) => {
              if (event.data.outcome !== "completed" || done.has(ctx.session.id)) return;
              done.add(ctx.session.id);
              log(ctx.session.id + ":a", [ctx.continue("part one"), ctx.continue("duplicate")]);
            },
          },
        });
      `,
      b: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        const done = new Set<string>();
        export default defineHook({
          events: {
            "turn.settled": (event, ctx) => {
              if (event.data.outcome !== "completed" || done.has(ctx.session.id)) return;
              done.add(ctx.session.id);
              log(ctx.session.id + ":b", ctx.continue("part two"));
            },
          },
        });
      `,
      c: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        const done = new Set<string>();
        export default defineHook({
          events: {
            "turn.settled": (event, ctx) => {
              if (event.data.outcome !== "completed" || done.has(ctx.session.id)) return;
              done.add(ctx.session.id);
              log(ctx.session.id + ":c", ctx.continue("conflict", {
                auth: { attributes: {}, authenticator: "test", issuer: "test", principalId: "bob", principalType: "user" },
              }));
            },
          },
        });
      `,
    });

    writeAgent("ender", {
      "keep-going": `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        export default defineHook({
          events: {
            "turn.settled": (_event, ctx) => {
              ctx.continue("say should never run");
            },
          },
        });
      `,
      "finish-job": `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        export default defineHook({
          events: {
            "turn.settled": (event, ctx) => {
              if (event.data.outcome === "completed") ctx.end("Job completed.");
            },
            "session.ended": (event, ctx) => {
              log(ctx.session.id + ":ended", event.data);
            },
          },
        });
      `,
    });

    writeAgent("clear-ender", {
      "after-clear": `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        export default defineHook({
          events: {
            "context.settled": (event, ctx) => {
              if (event.data.kind === "clear") ctx.end("Retired after clear.");
            },
            "session.ended": (event, ctx) => {
              log(ctx.session.id + ":ended", event.data);
            },
          },
        });
      `,
    });

    writeAgent("boom", {
      failing: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        export default defineHook({
          events: {
            "turn.started": (_event, ctx) => {
              log(ctx.session.id + ":runs", "started");
              throw new Error("missing credentials");
            },
            "turn.settled": (event, ctx) => {
              log(ctx.session.id + ":settled", event.data);
            },
          },
        });
      `,
    });

    writeAgent("emitter", {
      data: `
        import { defineHook } from "@nautilusengineering/teve/hooks";
        import { latestData } from "@nautilusengineering/teve/events";
        const log = (k: string, v: unknown) => { const s = (globalThis as any).__teveHookTestLogs; (s[k] ??= []).push(v); };
        export default defineHook({
          events: {
            "delivery.consumed": (event, ctx) => {
              log(ctx.session.id + ":prior", latestData(ctx.view, "session.note", { id: "note" }) ?? null);
              ctx.emitData("turn.open", { deliveryId: event.data.deliveryId });
            },
            "turn.settled": (event, ctx) => {
              ctx.emitData("follow_ups", { prompts: ["follow " + event.data.turnId] });
              ctx.emitData("session.note", { last: event.data.turnId }, { id: "note", scope: "session" });
            },
            "*": (event, ctx) => {
              if ((event.type as string) === "data.emitted") {
                log(ctx.session.id + ":recursive", event.type);
              }
            },
          },
        });
      `,
    });

    registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const cli = temporalCliPath();
    environment = await TestWorkflowEnvironment.createLocal(
      cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
    );
    worker = await createTeveWorker({
      root,
      registry,
      connection: environment.nativeConnection,
      provider: mock.provider,
    });
    running = worker.run();
  }, 60_000);

  afterAll(async () => {
    delete (globalThis as { __teveHookTestLogs?: HookLog }).__teveHookTestLogs;
    worker?.shutdown();
    await running;
    await environment?.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  test("persists facts, tool calls, usage, deltas, and memo without matching progress on *", async () => {
    const session = "hook-persist-1";
    const workflowId = sessionWorkflowId({ agent: "observer", session });
    const out = await runTurn({
      agent: "observer",
      session,
      text: "weather in Paris",
      auth: ALICE,
    });
    expect(out).toMatchObject({ type: "turn.end" });

    await waitFor(() => (logs[`${workflowId}:settled`]?.length ?? 0) >= 1, 15_000, "turn.settled");

    const facts = logs[`${workflowId}:facts`] as { type: string; line: number; index: number; idempotencyKey: string; memo: { run: number } }[];
    const deltas = logs[`${workflowId}:deltas`] as string[];
    const usages = logs[`${workflowId}:usage`] as { inputTokens: number; outputTokens: number }[];
    const [settled] = logs[`${workflowId}:settled`] as {
      outcome: string;
      turnId: string;
      reply: string[];
      tools: string[];
      usage: { inputTokens: number; outputTokens: number };
    }[];

    // Wildcard '*' never receives progress events like content.delta.
    expect(facts.some((f) => f.type === "content.delta")).toBe(false);
    expect(facts.map((f) => f.type)).toEqual(
      expect.arrayContaining(["session.started", "turn.started", "call.requested", "call.settled", "usage.recorded", "content.completed", "turn.settled"]),
    );
    // Positions are non-decreasing and idempotency keys are unique per (line, index).
    expect(new Set(facts.map((f) => f.idempotencyKey)).size).toBe(facts.length);
    expect(new Set(facts.map((f) => f.memo.run)).size).toBe(1);
    expect(deltas.join("")).toContain('"city":"Paris"');
    expect(usages.length).toBeGreaterThanOrEqual(2);
    expect(settled).toMatchObject({
      outcome: "completed",
      turnId: "turn_0",
      tools: ["get_weather"],
    });
    expect(settled?.reply[0]).toContain('"city":"Paris"');
    expect(settled?.usage.inputTokens).toBeGreaterThan(0);
    expect(settled?.usage.outputTokens).toBeGreaterThan(0);
  }, 60_000);

  test("delivers content.delta and turn.settled(cancelled) when a running turn is stopped, and turn.settled(failed) on error", async () => {
    const { client } = environment;
    const cancelSession = "hook-cancel-1";
    const cancelWorkflowId = sessionWorkflowId({ agent: "observer", session: cancelSession });

    const pending = runTurn({ agent: "observer", session: cancelSession, text: "hang", auth: ALICE });
    await waitFor(() => (logs[`${cancelWorkflowId}:deltas`]?.length ?? 0) >= 2, 15_000, "streamed deltas before stop");
    await cancelTurn(client, { agent: "observer", session: cancelSession });
    expect(await pending).toMatchObject({ type: "turn.cancelled" });

    await waitFor(() => (logs[`${cancelWorkflowId}:settled`]?.length ?? 0) >= 1, 15_000, "cancelled turn.settled");
    const [cancelled] = logs[`${cancelWorkflowId}:settled`] as { outcome: string; reply: string[] }[];
    expect(cancelled?.outcome).toBe("cancelled");
    expect((logs[`${cancelWorkflowId}:deltas`] as string[]).join("")).toContain("still thinking ");
    expect(cancelled?.reply.join("")).toContain("still thinking ");

    const failSession = "hook-fail-1";
    const failWorkflowId = sessionWorkflowId({ agent: "observer", session: failSession });
    const failed = await runTurn({ agent: "observer", session: failSession, text: "fail", auth: ALICE });
    expect(failed).toMatchObject({ type: "turn.error" });
    await waitFor(() => (logs[`${failWorkflowId}:settled`]?.length ?? 0) >= 1, 15_000, "failed turn.settled");
    expect(logs[`${failWorkflowId}:settled`]?.[0]).toMatchObject({
      outcome: "failed",
      error: { code: "TURN_FAILED" },
    });
  }, 60_000);

  test("a message that no model call read when a cancel stops the turn is consumed by the next turn", async () => {
    const { client } = environment;
    const ref = { agent: "observer", session: "hook-unread-1" };
    const workflowId = sessionWorkflowId(ref);
    type Fact = { type: string; turnId?: string; deliveryId?: string; outcome?: string };
    const facts = () => (logs[`${workflowId}:facts`] ?? []) as Fact[];

    const pending = runTurn({ ...ref, text: "call hold {}", auth: ALICE });
    await waitFor(() => facts().some((fact) => fact.type === "call.started"), 15_000, "hold started");
    const steer = runTurn({ ...ref, text: "and after that?", deliveryId: "hook-unread-steer", auth: ALICE });
    const handle = client.workflow.getHandle(workflowId);
    await expect.poll(async () => (await handle.fetchHistory()).events?.some((event) =>
      event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.meta?.updateId === "hook-unread-steer"), { timeout: 15_000 })
      .toBe(true);
    await cancelTurn(client, ref);
    expect(await pending).toMatchObject({ type: "turn.cancelled" });
    expect(await steer).toEqual({ type: "turn.end", text: "You said: and after that?" });

    await waitFor(() => (logs[`${workflowId}:settled`]?.length ?? 0) >= 2, 15_000, "second turn.settled");
    const stopped = facts().findIndex((fact) => fact.type === "turn.settled" && fact.turnId === "turn_0");
    const consumed = facts().filter((fact) => fact.type === "delivery.consumed" && fact.deliveryId === "hook-unread-steer");
    expect(facts()[stopped]?.outcome).toBe("cancelled");
    expect(consumed).toEqual([expect.objectContaining({ turnId: "turn_1" })]);
    expect(facts().indexOf(consumed[0] as Fact)).toBeGreaterThan(stopped);
  }, 60_000);

  test("Session.reply attributes the delivery and respects opening hooks before committing text", async () => {
    const { client } = environment;
    const agent = "reply-gate";
    const sessions = sessionOperations({ client, agent, channel: "eve", taskQueue: DEFAULT_TASK_QUEUE });
    const { sessionId } = await sessions.createSession({});
    const session = sessions.attachSession(sessionId);
    const ref = { agent, session: sessionId };
    const workflowId = sessionWorkflowId(ref);
    await runTurn({ ...ref, text: "hello", auth: ALICE });
    const before = mock.model.doStreamCalls.length;
    const post = async (id: string) => {
      await session.reply(`  ${id}  `, { idempotencyKey: id, auth: BOB });
      let last;
      for await (const event of streamTurn(client, ref, 0, id)) last = event;
      return last;
    };
    expect(await post("blocked")).toMatchObject({ type: "turn.cancelled" });
    expect(await post("failed")).toMatchObject({ type: "turn.error", message: "audit unavailable" });
    expect(await post("posted")).toEqual({ type: "turn.end", text: "  posted  " });
    expect(logs[workflowId]).toEqual(Array(3).fill({
      principal: { id: "bob", type: "user", issuer: "test" }, current: BOB, initiator: ALICE,
    }));
    expect((await getMessages(client, ref)).slice(2)).toEqual([{ role: "assistant", content: "  posted  " }]);
    expect(mock.model.doStreamCalls).toHaveLength(before);

    const page = await client.workflow.getHandle(workflowId).query<EventsPage, [number]>(EVENTS_QUERY, 0);
    const translate = sessionLineTranslator(workflowId, 0, { modelEvents: true });
    const facts = page.events.flatMap(([offset, data]) => {
      const line = translate({ topic: EVENTS_TOPIC, offset, data });
      return line && "facts" in line ? line.facts : [];
    });
    expect(facts.slice(-6)).toMatchObject([
      { type: "delivery.admitted", data: { deliveryId: "posted", reply: true } },
      { type: "turn.started", data: { cause: { deliveryId: "posted" } } },
      { type: "delivery.consumed", data: { parts: [] } },
      { type: "content.completed", data: { kind: "text", phase: "reply", value: "  posted  " } },
      { type: "turn.settled", data: { outcome: "completed" } },
      { type: "delivery.settled", data: { outcome: "handled" } },
    ]);
  }, 60_000);

  test("opening ctx.cancel stops before model call and lets only the cancelling hook redirect with ctx.continue", async () => {
    const session = "hook-redirect-1";
    const workflowId = sessionWorkflowId({ agent: "redirector", session });

    const first = await runTurn({ agent: "redirector", session, text: "say original", auth: ALICE });
    expect(first).toMatchObject({ type: "turn.cancelled" });

    await waitFor(() => (logs[`${workflowId}:turns`]?.length ?? 0) >= 2, 15_000, "redirected turn completed");
    expect(logs[`${workflowId}:guardContinue`]).toEqual([{ queued: true }]);
    expect(logs[`${workflowId}:otherContinue`]).toEqual([{ queued: false, reason: "not-completed" }]);
    expect(logs[`${workflowId}:turns`]).toEqual([
      { outcome: "cancelled", cause: { hook: "guard" } },
      { outcome: "completed", cause: undefined },
    ]);
  }, 60_000);

  test("merges ctx.continue across hooks for one principal and reports already-queued and auth-conflict", async () => {
    const session = "hook-merge-1";
    const workflowId = sessionWorkflowId({ agent: "merger", session });

    const out = await runTurn({ agent: "merger", session, text: "say start", auth: ALICE });
    expect(out).toMatchObject({ type: "turn.end", text: "start" });

    await waitFor(
      () => ((logs[`${workflowId}:admitted`] as { source?: { hook?: string } }[] | undefined)?.filter((e) => e.source?.hook).length ?? 0) >= 2,
      15_000,
      "merged hook continuation admitted",
    );
    expect(logs[`${workflowId}:a`]).toEqual([[{ queued: true }, { queued: false, reason: "already-queued" }]]);
    expect(logs[`${workflowId}:b`]).toEqual([{ queued: true }]);
    expect(logs[`${workflowId}:c`]).toEqual([{ queued: false, reason: "auth-conflict" }]);
    expect(logs[`${workflowId}:admitted`]).toEqual([
      { source: { channel: "direct" }, principal: "alice" },
      { source: { channel: "direct", hook: "a" }, principal: null },
      { source: { channel: "direct", hook: "b" }, principal: null },
    ]);
  }, 60_000);

  test("ctx.end on turn.settled drops continuations, retires the session, and runs session.ended hooks", async () => {
    const { client } = environment;
    const session = "hook-end-1";
    const workflowId = sessionWorkflowId({ agent: "ender", session });

    const out = await runTurn({ agent: "ender", session, text: "say done", auth: ALICE });
    expect(out).toMatchObject({ type: "turn.end", text: "done" });

    await waitFor(() => (logs[`${workflowId}:ended`]?.length ?? 0) >= 1, 15_000, "session.ended");
    expect(logs[`${workflowId}:ended`]?.[0]).toMatchObject({
      outcome: "completed",
      cause: { hook: "finish-job" },
    });
    const handle = client.workflow.getHandle(workflowId);
    await handle.result();
    expect((await handle.describe()).status.name).toBe("COMPLETED");
  }, 60_000);

  test("ctx.end on between-turns clear retires the session and runs session.ended hooks", async () => {
    const { client } = environment;
    const session = "hook-clear-end-1";
    const workflowId = sessionWorkflowId({ agent: "clear-ender", session });

    const out = await runTurn({ agent: "clear-ender", session, text: "say hi", auth: ALICE });
    expect(out).toMatchObject({ type: "turn.end", text: "hi" });

    await client.workflow.getHandle(workflowId).executeUpdate(CLEAR_UPDATE, { args: [{}] });
    await waitFor(() => (logs[`${workflowId}:ended`]?.length ?? 0) >= 1, 15_000, "clear session.ended");
    expect(logs[`${workflowId}:ended`]?.[0]).toMatchObject({
      outcome: "completed",
      cause: { hook: "after-clear" },
    });
    const handle = client.workflow.getHandle(workflowId);
    await handle.result();
    expect((await handle.describe()).status.name).toBe("COMPLETED");
  }, 60_000);

  test("an unhandled error in a turn.started hook fails the turn once without retrying", async () => {
    const session = "hook-boom-1";
    const workflowId = sessionWorkflowId({ agent: "boom", session });

    const out = await runTurn({ agent: "boom", session, text: "say never", auth: ALICE });
    expect(out).toMatchObject({ type: "turn.error", message: "missing credentials" });

    await waitFor(() => (logs[`${workflowId}:settled`]?.length ?? 0) >= 1, 15_000, "boom turn.settled");
    expect(logs[`${workflowId}:runs`]).toEqual(["started"]);
    expect(logs[`${workflowId}:settled`]?.[0]).toMatchObject({
      outcome: "failed",
      error: { code: "TURN_FAILED", message: "missing credentials" },
    });
  }, 60_000);

  test("ctx.emitData publishes opening and post-turn facts to the session stream without re-triggering hooks", async () => {
    const { client } = environment;
    const session = "hook-emit-1";
    const workflowId = sessionWorkflowId({ agent: "emitter", session });

    const first = await runTurn({ agent: "emitter", session, text: "say hello", auth: ALICE });
    expect(first).toMatchObject({ type: "turn.end", text: "hello" });

    await waitForSessionEvent(
      client,
      workflowId,
      (event) => event.type === "data.emitted" && event.kind === "session.note",
    );

    const handle = client.workflow.getHandle(workflowId);
    const readAll = await handle.query<ReadFrom, [number]>(READ_FROM_QUERY, 0);
    expect(readAll.end).toBeGreaterThan(readAll.start);

    const second = await runTurn({ agent: "emitter", session, text: "say again", auth: ALICE });
    expect(second).toMatchObject({ type: "turn.end", text: "again" });

    await waitForSessionEvent(
      client,
      workflowId,
      (event) =>
        event.type === "data.emitted" &&
        event.kind === "follow_ups" &&
        (event.value as { prompts?: string[] }).prompts?.[0] === "follow turn_1",
    );

    expect(logs[`${workflowId}:prior`]).toEqual([null, { last: "turn_0" }]);
    expect(logs[`${workflowId}:recursive`]).toBeUndefined();
  }, 60_000);
});
