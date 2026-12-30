import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Context } from "@temporalio/activity";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { createRunner, RunConcurrencyError, setMaxWorkers } from "run";
import { sessionEvents } from "../src/channels/deliver.js";
import { answerQuestion, cancelTurn, getMessages, getTurnState, pendingInteractions, respond, sendMessage, sessionStreamOffset, streamTurn, sessionWorkflowId, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { TASK_BINDING_QUERY, type ChildBinding } from "../src/execution/tasks/types.js";
import { localToolArtifactStore } from "../src/local-tool-artifacts.js";
import { EVENTS_TOPIC, MESSAGE_UPDATE, OPEN_QUESTION_QUERY } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { startMcpServer } from "./mcp-server.js";
import { createMockProvider } from "./mock-model.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { PROGRAM_LIMITS as limit } from "../src/execution/code-mode/limits.js";
import { readCheckpoint, signCheckpoint } from "../src/execution/code-mode/continuation.js";
import { runWorkflowProgramStep } from "../src/execution/code-mode/sandbox.js";
import type { ProgramHostRequest, ProgramHostOutcome, ProgramStepInput, ProgramStepResult } from "../src/execution/code-mode/types.js";

const key = "test-code-mode-signing-key-0123456789";
const keyEnv = "TEVE_CODE_MODE_SIGNING_KEY";
const previousKeyEnv = "TEVE_CODE_MODE_PREVIOUS_SIGNING_KEY";
type Start = Extract<ProgramStepInput, { js: string }>;
type Interrupted = Extract<ProgramStepResult, { status: "interrupted" }>;

beforeEach(() => {
  vi.stubEnv(keyEnv, key);
  vi.stubEnv(previousKeyEnv, undefined);
});
afterEach(() => vi.unstubAllEnvs());

const start = (js: string, overrides: Partial<Start> = {}): Start => ({
  programId: "program-1",
  step: 0,
  startedAtMs: Date.now(),
  agents: { research: { description: "Reads the report" } },
  maxSubagents: 4,
  js,
  ...overrides,
});

async function pause(input: ProgramStepInput): Promise<Interrupted> {
  const result = await runWorkflowProgramStep(input);
  if (result.status !== "interrupted") throw new Error(JSON.stringify(result));
  return result;
}

const resume = (waiting: Interrupted, step: number, output: string | null = null) => ({
  programId: "program-1",
  step,
  continuation: waiting.continuation,
  outcomes: waiting.requests.map(({ index }): ProgramHostOutcome => ({ index, status: "completed", output })),
});

test("runs a program with no host call and exposes only the authorized catalog", async () => {
  const metadata = { description: "Reads the report", internalId: "not for the guest" };
  expect(await runWorkflowProgramStep(start(`
    console.log("ready", { value: 3 });
    return { agents: ctx.agents, frozen: Object.isFrozen(ctx) && Object.isFrozen(ctx.agents.research) };
  `, { agents: { research: metadata } }))).toEqual({
    status: "completed",
    result: { agents: { research: { description: "Reads the report" } }, frozen: true },
    logs: ['ready {"value":3}'], progress: [], completedHostCalls: 0,
  });
});

test("reports calls in source order and resumes by index without repeating progress or logs", async () => {
  const first = await pause(start(`
    console.log("before");
    await ctx.progress({ stage: "start" });
    const replies = await Promise.all([
      ctx.agent("research", {
        message: "Read it", outputSchema: { type: "object" },
        files: [{ url: "https://example.test/report.pdf", mediaType: "application/pdf" }],
      }),
      ctx.ask({ prompt: "Continue?", display: "confirmation", options: [{ id: "yes", label: "Yes", style: "primary" }] }),
    ]);
    await ctx.progress({ stage: "end" });
    console.log("after");
    return replies;
  `));
  expect(first.requests.map(({ kind }) => kind)).toEqual(["agent", "ask"]);
  expect(first.requests[0]).toMatchObject({
    target: "research", input: { message: "Read it", outputSchema: { type: "object" }, files: [{ url: "https://example.test/report.pdf" }] },
  });
  expect(first.requests[1]).toMatchObject({ request: { prompt: "Continue?", options: [{ id: "yes", style: "primary" }] } });
  expect(first.requests[0]!.index).toBeLessThan(first.requests[1]!.index);
  expect(first.progress).toEqual([{ index: expect.any(Number), update: { stage: "start" } }]);
  expect(first.logs).toEqual(["before"]);

  const next = await runWorkflowProgramStep({
    ...resume(first, 1),
    outcomes: [
      { index: first.requests[1]!.index, status: "completed", output: { status: "answered", optionId: "yes" } },
      { index: first.requests[0]!.index, status: "completed", output: { report: "done" } },
    ],
  });
  expect(next).toEqual({
    status: "completed", result: [{ report: "done" }, { status: "answered", optionId: "yes" }],
    progress: [{ index: expect.any(Number), update: { stage: "end" } }], logs: ["after"], completedHostCalls: 2,
  });
});

function runStepInFreshProcess(input: ProgramStepInput) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { readFileSync, writeFileSync } from "node:fs";
    // Resolve the library's emitted .js specifiers against the source checkout.
    registerHooks({ resolve(specifier, context, next) {
      if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.includes("/src/")) {
        try { return next(specifier, context); }
        catch (error) {
          if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
          return next(specifier.slice(0, -3) + ".ts", context);
        }
      }
      return next(specifier, context);
    } });
    const { runWorkflowProgramStep } = await import("./src/execution/code-mode/sandbox.ts");
    writeFileSync(3, JSON.stringify(await runWorkflowProgramStep(JSON.parse(readFileSync(0, "utf8")))));
  `], { input: JSON.stringify(input), encoding: "utf8", timeout: 12_000, stdio: ["pipe", "pipe", "pipe", "pipe"] });
}

test("resumes the activity in a fresh Node process", async () => {
  const first = await pause(start("return 1 + Number(await ctx.sleep(1));"));
  const child = runStepInFreshProcess(resume(first, 1, "41"));
  expect(child.status, child.stderr || child.error?.message).toBe(0);
  expect(JSON.parse(child.output[3]!)).toMatchObject({ status: "completed", result: 42 });
});

test.each(["globalThis.console.log", "console.error"])("bounds %s without writing to stdout or stderr", (oversized) => {
  const child = runStepInFreshProcess(start(`
    globalThis.console.log();
    globalThis.console.log("global log");
    console.error("local error");
    globalThis.console.log("x".repeat(7 * 1024));
    console.error("y".repeat(512));
    ${oversized}("z".repeat(9 * 1024));
    return true;
  `));
  expect(child.status, child.stderr || child.error?.message).toBe(0);
  expect(child.stdout).toBe("");
  expect(child.stderr).toBe("");
  const result = JSON.parse(child.output[3]!);
  expect(result).toMatchObject({ status: "completed", result: true, logs: ["", "global log", "local error", "x".repeat(7 * 1024), "y".repeat(512)] });
  expect(Buffer.byteLength(JSON.stringify(result.logs))).toBeLessThanOrEqual(limit.logs);
});

test("throws a failed host call inside the guest", async () => {
  const first = await pause(start('try { await ctx.sleep(1); } catch (error) { return error.message; }'));
  const next = await runWorkflowProgramStep({
    ...resume(first, 1),
    outcomes: [{ index: first.requests[0]!.index, status: "failed", error: "Timer was cancelled." }],
  });
  expect(next).toMatchObject({ status: "completed", result: "Timer was cancelled.", completedHostCalls: 0 });
});

test("rejects tampering, another program or step, a wrong key, and a different runner or digest", async () => {
  const first = await pause(start("return await ctx.sleep(1);"));
  const input = resume(first, 1);
  const wrongSignature = (input.continuation[0] === "a" ? "b" : "a") + input.continuation.slice(1);
  const { state, runnerToken } = readCheckpoint(first.continuation, [key]);
  for (const invalid of [
    { ...input, continuation: wrongSignature },
    { ...input, programId: "another-program" },
    { ...input, step: 2 },
    { ...input, continuation: signCheckpoint({ ...state, version: "old-runner" }, runnerToken, key) },
    { ...input, continuation: signCheckpoint({ ...state, sourceDigest: "old-digest" }, runnerToken, key) },
  ]) {
    expect(await runWorkflowProgramStep(invalid)).toMatchObject({ status: "failed", code: "PROGRAM_CONTINUATION" });
  }
  vi.stubEnv(keyEnv, "different-key-0123456789-0123456789");
  expect(await runWorkflowProgramStep(input)).toMatchObject({ status: "failed", code: "PROGRAM_CONTINUATION" });
});

test("resumes with the previous signing key and signs the next continuation with the current key", async () => {
  const first = await pause(start("await ctx.sleep(1); return await ctx.sleep(1);"));
  vi.stubEnv(keyEnv, "rotated-signing-key-0123456789-0123456789");
  vi.stubEnv(previousKeyEnv, key);
  const next = await pause(resume(first, 1));
  vi.stubEnv(previousKeyEnv, undefined);
  expect(await runWorkflowProgramStep(resume(next, 2, "after rotation"))).toMatchObject({
    status: "completed", result: "after rotation", completedHostCalls: 2,
  });
  expect(await runWorkflowProgramStep(resume(first, 1))).toMatchObject({
    status: "failed", code: "PROGRAM_CONTINUATION",
  });
});

test("rejects missing, duplicate, and unexpected outcomes", async () => {
  const first = await pause(start("return await Promise.all([ctx.sleep(1), ctx.sleep(2)]);"));
  const input = resume(first, 1);
  for (const outcomes of [
    input.outcomes.slice(0, 1),
    [input.outcomes[0]!, input.outcomes[0]!],
    [input.outcomes[0]!, { ...input.outcomes[1]!, index: 999 }],
  ]) {
    expect(await runWorkflowProgramStep({ ...input, outcomes })).toMatchObject({ status: "failed", code: "PROGRAM_OUTCOMES" });
  }
});

test("blocks Node globals, module loading, network and file access", async () => {
  const result = await runWorkflowProgramStep(start(`
    let fs, environment, evaluated, constructed;
    try { await import("node:fs"); fs = true; } catch { fs = false; }
    try { environment = globalThis.process.env.TEVE_CODE_MODE_SIGNING_KEY; } catch { environment = null; }
    try { eval("42"); evaluated = true; } catch { evaluated = false; }
    try { Function("return 42")(); constructed = true; } catch { constructed = false; }
    return {
      globals: [typeof process, typeof require, typeof fetch, typeof fsRead, typeof Deno, typeof Bun,
        typeof ctx.files, typeof ctx.getSandbox, typeof ctx.env, typeof tools],
      ctxKeys: Object.keys(ctx),
      fs, environment, evaluated, constructed,
      console: typeof globalThis.console.log,
    };
  `));
  expect(result).toMatchObject({
    status: "completed",
    result: {
      globals: Array(10).fill("undefined"),
      ctxKeys: ["agents", "agent", "ask", "sleep", "progress"],
      fs: false, environment: null, evaluated: false, constructed: false, console: "function",
    },
  });
});

test("refuses guest access to uncatalogued agents and non-HTTPS file references", async () => {
  for (const js of [
    'return ctx.agent("constructor", { message: "Denied" });',
    'return ctx.agent("research", { message: "Denied", files: [{url: "file:///report", mediaType: "text/plain"}] });',
    'return ctx.agent("research", { message: "Denied", files: [{url: "https://u:p@example.test/report", mediaType: "text/plain"}] });',
  ]) {
    expect(await runWorkflowProgramStep(start(js))).toMatchObject({ status: "failed" });
  }
});

describe("program limits", () => {
  test.each([
    [`//${"😀".repeat(8 * 1024)}`, "PROGRAM_SOURCE_LIMIT"],
    ['return "x".repeat(256 * 1024 - 8);', "PROGRAM_ENVELOPE_LIMIT"],
    ['return ctx.agent("research", { message: "x".repeat(16 * 1024) });', "PROGRAM_HOST_INPUT_LIMIT"],
    ['return Promise.all(Array.from({length: 5}, () => ctx.sleep(1)));', "PROGRAM_CONCURRENT_LIMIT"],
    ['for (let i = 0; i < 17; i++) await ctx.progress(null);', "PROGRAM_PROGRESS_LIMIT"],
    ['await ctx.progress("x".repeat(1024));', "PROGRAM_PROGRESS_VALUE_LIMIT"],
    ['while (true) {}', "RUN_CPU_TIMEOUT"],
  ])("fails a step at its %s budget", async (js, code) => {
    expect(await runWorkflowProgramStep(start(js))).toMatchObject({ status: "failed", code });
  });

  test("counts the encoded step input", async () => {
    const input = start("return true", { agents: { research: { description: "x".repeat(256 * 1024) } } });
    expect(await runWorkflowProgramStep(input)).toMatchObject({ status: "failed", code: "PROGRAM_ENVELOPE_LIMIT" });
  });

  test("rejects oversized incoming continuation tokens", async () => {
    const result = await runWorkflowProgramStep({
      programId: "program-1", step: 1, continuation: "x".repeat(256 * 1024 + 1), outcomes: [],
    });
    expect(result).toMatchObject({ status: "failed", code: "PROGRAM_CONTINUATION_LIMIT" });
  });

  test("checks success and failure outcomes against the host output byte limit", async () => {
    const first = await pause(start("return await ctx.sleep(1);"));
    const input = resume(first, 1, "😀".repeat(4096));
    expect(await runWorkflowProgramStep(input)).toMatchObject({
      status: "failed", code: "PROGRAM_HOST_OUTPUT_LIMIT", completedHostCalls: 1,
    });
    expect(await runWorkflowProgramStep({
      ...input, outcomes: [{ index: first.requests[0]!.index, status: "failed", error: "x".repeat(16 * 1024) }],
    })).toMatchObject({ status: "failed", code: "PROGRAM_HOST_OUTPUT_LIMIT" });
  });

  test("counts calls across steps and reports earlier completions on failure", async () => {
    let next: ProgramStepResult = await pause(start(`
      for (let i = 0; i < 4; i++) await Promise.all(Array.from({length: 4}, () => ctx.sleep(1)));
      await ctx.sleep(1);
    `));
    for (let step = 1; step <= 4; step += 1) {
      if (next.status !== "interrupted") throw new Error(JSON.stringify(next));
      expect(next.requests).toHaveLength(4);
      next = await runWorkflowProgramStep(resume(next, step));
    }
    expect(next).toMatchObject({ status: "failed", code: "PROGRAM_HOST_CALL_LIMIT", completedHostCalls: 16 });
  });

  test("honors maxSubagents across steps", async () => {
    const first = await pause(start(`
      await ctx.agent("research", { message: "One" });
      await ctx.agent("research", { message: "Two" });
    `, { maxSubagents: 1 }));
    expect(await runWorkflowProgramStep(resume(first, 1, "done"))).toMatchObject({
      status: "failed", code: "PROGRAM_SUBAGENT_LIMIT", completedHostCalls: 1,
    });
  });

  test("rejects an oversized continuation before returning another request batch", async () => {
    let next: ProgramStepResult = await pause(start(`
      for (let i = 0; i < 4; i++) await Promise.all(Array.from({length: 4}, () => ctx.sleep(1)));
    `));
    for (let step = 1; step <= 3 && next.status === "interrupted"; step += 1) {
      next = await runWorkflowProgramStep(resume(next, step, "\\".repeat(7_500)));
    }
    expect(next).toMatchObject({
      status: "failed", code: "PROGRAM_CONTINUATION_LIMIT", completedHostCalls: expect.any(Number),
    });
    expect(next).not.toHaveProperty("requests");
  });

  test("bounds cumulative log bytes across steps", async () => {
    const first = await pause(start(`
      console.log("x".repeat(7 * 1024));
      await ctx.sleep(1);
      console.warn("y".repeat(1024));
      return true;
    `));
    const last = await runWorkflowProgramStep(resume(first, 1));
    expect(last).toMatchObject({ status: "completed", result: true, logs: [] });
    expect(first.logs).toEqual(["x".repeat(7 * 1024)]);
    expect(Buffer.byteLength(JSON.stringify([...first.logs, ...last.logs]))).toBeLessThanOrEqual(8 * 1024);
  });

  test("bounds guest memory", async () => {
    expect(await runWorkflowProgramStep(start("return new ArrayBuffer(65 * 1024 * 1024).byteLength;")))
      .toMatchObject({ status: "failed", error: expect.stringMatching(/memory/i) });
  });

  test("bounds wall time when the guest waits forever without calling the host", async () => {
    expect(await runWorkflowProgramStep(start("return await new Promise(() => {});")))
      .toMatchObject({ status: "failed", code: "RUN_TIMEOUT" });
  }, 12_000);

  test("a resumed program waits for a hung step and keeps the completed host outcome", async () => {
    const waiting = await pause(start("return await ctx.sleep(1);"));
    const input = resume(waiting, 1, "recorded outcome");
    const slot = Promise.withResolvers<void>();
    const stop = new AbortController();
    setMaxWorkers(1);
    const blocker = createRunner({ syncHostFunctions: {
      test: { occupy() { slot.resolve(); return null; } },
    } }).run({
      source: "test.occupy(); await new Promise(() => {});",
      limits: { timeoutMs: limit.wallMs },
      abortSignal: stop.signal,
    }).catch((error: unknown) => error);
    try {
      await Promise.race([slot.promise, blocker.then((error) => { throw error; })]);
      expect(await runWorkflowProgramStep(input)).toMatchObject({
        status: "completed", result: "recorded outcome", completedHostCalls: 1,
      });
      expect(await blocker).toMatchObject({ code: "RUN_TIMEOUT" });
    } finally {
      stop.abort();
      await blocker;
      setMaxWorkers();
    }
  }, 18_000);

  test("rejects the step after the whole program deadline", async () => {
    const first = await pause(start("return await ctx.sleep(1);"));
    const { state, runnerToken } = readCheckpoint(first.continuation, [key]);
    expect(await runWorkflowProgramStep({
      ...resume(first, 1), continuation: signCheckpoint({ ...state, deadlineMs: Date.now() - 1 }, runnerToken, key),
    })).toMatchObject({ status: "failed", code: "PROGRAM_DEADLINE" });
  });
});

describe("code mode in a Temporal session", () => {
  let root: string;
  let mcp: Awaited<ReturnType<typeof startMcpServer>>;
  let env: TestWorkflowEnvironment;
  let worker: Worker | undefined;
  let running: Promise<void>;
  const rootMock = createMockProvider().model;
  const rootModel = new MockLanguageModelV4({
    async doStream(options) {
      const latest = options.prompt.at(-1);
      if (latest?.role === "user" && latest.content.some((part) => part.type === "text" && part.text.startsWith("[Tasks]"))) {
        const command = options.prompt.findLastIndex((message) => message.role === "user" &&
          message.content.some((part) => part.type === "text" && /^call (foreground|toolbox|resumable|bash) /.test(part.text)));
        if (command >= 0 && !options.prompt.slice(command + 1).some((message) => message.role === "tool")) {
          return await rootMock.doStream({ ...options, prompt: [...options.prompt, options.prompt[command]!] });
        }
      }
      const cancel = options.prompt.findLast((message) => message.role === "user" &&
        message.content.some((part) => part.type === "text" && part.text.startsWith("call eve__task_cancel ")));
      if (cancel !== undefined && !options.prompt.some((message) => message.role === "tool" &&
          message.content.some((part) => part.type === "tool-result" && part.toolName === "eve__task_cancel"))) {
        return await rootMock.doStream({ ...options, prompt: [...options.prompt, cancel] });
      }
      return await rootMock.doStream(options);
    },
  });
  const childMock = createMockProvider().model;
  const childReply = "\n".repeat(2000) + "x".repeat(limit.hostValue - 4003) + "!";
  const childModel = new MockLanguageModelV4({
    async doStream(options) {
      const last = options.prompt.at(-1);
      const command = last?.role === "user" && last.content.find((part) => part.type === "text")?.text;
      if (command !== "boundary reply" && command !== "oversized reply") return await childMock.doStream(options);
      return { stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text" },
        { type: "text-delta", id: "text", delta: command === "boundary reply" ? childReply : childReply + "x" },
        { type: "text-end", id: "text" },
        { type: "finish", finishReason: { unified: "stop", raw: undefined },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } },
      ]) };
    },
  });
  const provider = new MockProviderV4({ languageModels: { root: rootModel, child: childModel } });

  async function startWorker() {
    const registry = new AgentRegistry(root);
    registry.publicUrl = "https://program.test";
    expect(await registry.load()).toEqual([]);
    await registry.prepareSandboxes();
    worker = await createTeveWorker({
      root, registry, connection: env.nativeConnection, provider,
      toolArtifacts: { project: "code-mode", store: localToolArtifactStore(path.join(root, ".teve", "artifacts")) },
    });
    running = worker.run();
  }

  async function stopWorker() {
    worker?.shutdown();
    await running;
    worker = undefined;
  }

  beforeAll(async () => {
    vi.stubEnv(keyEnv, key);
    vi.stubEnv(previousKeyEnv, undefined);
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    root = copyFixture("reply-to");
    const main = path.join(root, "agents", "main");
    writeFileSync(path.join(main, "agent.ts"), 'export default { model: "root", maxSteps: 16 };');
    for (const [tool, mode] of [["workflow", "task"], ["foreground", "execute"]]) {
      writeFileSync(path.join(main, "tools", `${tool}.ts`), `
        import { workflow } from "@nautilusengineering/teve/tools/workflow";
        export default workflow(${mode === "task" ? "" : '{ mode: "execute", maxSubagents: 10 }'});
      `);
    }
    writeFileSync(path.join(main, "tools", "toolbox.ts"), `
      import { workflow } from "@nautilusengineering/teve/tools/workflow";
      export default { ...workflow({ mode: "execute", tools: true }), label: { start: () => "Run toolbox" } };
    `);
    writeFileSync(path.join(main, "sandbox.ts"), `
      import { defineSandbox } from "@nautilusengineering/teve/sandbox";
      import { JustBashSandbox } from "@nautilusengineering/teve/sandbox/just-bash";
      export const environment = JustBashSandbox.environment();
      export default defineSandbox(() => environment.open());
    `);
    const standalone = path.join(root, "agents", "standalone");
    mkdirSync(path.join(standalone, "tools"), { recursive: true });
    writeFileSync(path.join(standalone, "agent.ts"), 'export default { model: "root" };');
    writeFileSync(path.join(standalone, "instructions.md"), "Run the requested tool.");
    copyFileSync(path.join(main, "sandbox.ts"), path.join(standalone, "sandbox.ts"));
    writeFileSync(path.join(standalone, "tools", "report.ts"), `
      import { defineWorkflowTool, toolOutput } from "@nautilusengineering/teve/tools";
      export default defineWorkflowTool({
        description: "Prepare a report.",
        inputSchema: { type: "object" },
        async execute(_, ctx) {
          const count = await ctx.step("count", () => {
            const key = Symbol.for("teve.test.steered-report");
            return globalThis[key] = (globalThis[key] || 0) + 1;
          });
          return { count, sleep: await ctx.sleep("3 seconds"), private: "client only" };
        },
        toModelOutput: (value) => toolOutput.text("report " + value.count),
      });
    `);
    writeFileSync(path.join(standalone, "tools", "chart.ts"), `
      import { defineWorkflowTool, toolOutput, toolOutputPart } from "@nautilusengineering/teve/tools";
      export default defineWorkflowTool({
        description: "Draw a chart.",
        inputSchema: { type: "object" },
        async execute(_, ctx) {
          await ctx.sleep("3 seconds");
          return "chart ready";
        },
        toModelOutput: () => toolOutput.content([
          toolOutputPart.text("Sales by month"),
          toolOutputPart.file("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=", { mediaType: "image/png" }),
        ]),
      });
    `);
    mcp = await startMcpServer(new Set(["test-token"]));
    mkdirSync(path.join(main, "connections"), { recursive: true });
    writeFileSync(path.join(main, "connections", "tracker.ts"), `
      import { ConnectionAuthorizationRequiredError, defineInteractiveAuthorization, defineMcpClientConnection } from "@nautilusengineering/teve/connections";
      export default defineMcpClientConnection({
        url: ${JSON.stringify(mcp.url)}, description: "A connection that needs sign-in.",
        auth: defineInteractiveAuthorization({
          getToken() { throw new ConnectionAuthorizationRequiredError("tracker"); },
          startAuthorization() { return { challenge: { url: "https://tracker.test/connect" } }; },
          completeAuthorization() { throw new Error("This test never grants a token."); },
        }),
      });
    `);
    writeFileSync(path.join(main, "tools", "deferred_review.ts"), `
      import { defineWorkflowTool } from "@nautilusengineering/teve/tools";
      export default defineWorkflowTool({
        description: "Review the request.",
        deferred: true,
        inputSchema: { type: "object" },
        async execute() { return "unexpected execution"; },
      });
    `);
    writeFileSync(path.join(main, "tools", "guarded.ts"), `
      import { always } from "@nautilusengineering/teve/tools/approval";
      import { toolOutput } from "@nautilusengineering/teve/tools";
      export default {
        description: "Read a protected raw value.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object", required: ["raw", "callId"], properties: { raw: { type: "integer" }, callId: { type: "string" } } },
        approval: always(),
        label: { start: () => "Read guarded value", complete: () => "Read complete" },
        async execute(input, ctx) {
          if (input.readStep && !JSON.stringify(await ctx.messages()).includes("call toolbox")) {
            throw new Error("The program lost its original model step.");
          }
          const key = Symbol.for("teve.test.program-executions");
          globalThis[key] = (globalThis[key] || 0) + 1;
          return { raw: 42, callId: ctx.callId };
        },
        toModelOutput: () => toolOutput.text("model view"),
      };
    `);
    writeFileSync(path.join(main, "tools", "malformed.ts"), `
      export default {
        description: "Return a malformed output.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } },
        execute: () => ({ count: "invalid" }),
      };
    `);
    writeFileSync(path.join(main, "tools", "client_only.ts"), `
      export default {
        description: "Completed by the client.",
        inputSchema: { type: "object" }, outputSchema: { type: "object" },
      };
    `);
    writeFileSync(path.join(main, "tools", "no_reply.ts"), 'export { default } from "@nautilusengineering/teve/tools/no_reply";');
    writeFileSync(path.join(main, "tools", "who_called.ts"), `
      export default {
        description: "Say who sent the message of this turn.",
        inputSchema: { type: "object", properties: { readStep: { type: "boolean" } } },
        async execute({ readStep }, ctx) {
          if (!readStep) return { sender: ctx.session.auth.current?.principalId ?? null };
          const messages = await ctx.messages();
          return { contextLength: messages[0].content.length, opening: messages[1].content };
        },
      };
    `);
    writeFileSync(path.join(main, "tools", "write_counter.ts"), `
      export default {
        description: "Write to the current sandbox.",
        inputSchema: { type: "object" },
        async execute(input, ctx) {
          const key = Symbol.for("teve.test.sandbox-writers");
          if (globalThis[key]) throw new Error("Concurrent writers reached the sandbox.");
          globalThis[key] = true;
          try {
            const sandbox = await ctx.getSandbox();
            await new Promise((resolve) => setTimeout(resolve, 40));
            await sandbox.writeTextFile({ path: "/tmp/teve-program-counter", content: String(input.number) });
            return input.number;
          } finally {
            globalThis[key] = false;
          }
        },
      };
    `);
    const reviewer = path.join(main, "subagents", "reviewer");
    mkdirSync(reviewer, { recursive: true });
    writeFileSync(path.join(reviewer, "agent.ts"), 'export default { model: "child", description: "Review a report", tool: false };');
    const resumable = path.join(main, "subagents", "resumable");
    mkdirSync(resumable, { recursive: true });
    writeFileSync(path.join(resumable, "agent.ts"), 'export default { model: "child", description: "Resume work" };');
    for (const [name, options] of [
      ["program-step", 'dynamicDefinitions: "step"'],
      ["program-prepare", 'prepareStep: () => ({})'],
    ] as const) {
      const agent = path.join(root, "agents", name);
      mkdirSync(path.join(agent, "tools"), { recursive: true });
      mkdirSync(path.join(agent, "subagents", "reviewer"), { recursive: true });
      writeFileSync(path.join(agent, "agent.ts"), `export default { model: "root", ${options} };`);
      writeFileSync(path.join(agent, "instructions.md"), "Run the requested program.");
      writeFileSync(path.join(agent, "tools", "workflow.ts"),
        'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
      writeFileSync(path.join(agent, "subagents", "reviewer", "agent.ts"),
        'export default { model: "child", description: "Review a report", tool: false };');
    }
    const cli = temporalCliPath();
    env = await TestWorkflowEnvironment.createLocal({
      ...(cli && { server: { executable: { type: "existing-path", path: cli } } }),
    });
    await startWorker();
  }, 20_000);

  afterAll(async () => {
    await stopWorker();
    await env?.teardown();
    await mcp?.close();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  const ref = (session: string) => ({ agent: "main", session });
  const parent = (session: string) => env.client.workflow.getHandle(sessionWorkflowId(ref(session)));
  const collect = async (stream: AsyncIterable<SessionOutput>, seen: SessionOutput[] = []) => {
    for await (const event of stream) seen.push(event);
    return seen;
  };
  const caller = { authenticator: "test", principalType: "user", principalId: "requester", attributes: {} };
  const run = (session: string, js: string, tool = "foreground", seen?: SessionOutput[]) =>
    collect(sendMessage(env.client, {
      ...ref(session), text: `call ${tool} ${JSON.stringify({ js })}`,
      ...(tool === "toolbox" && { auth: caller, approvals: true }),
    }), seen);
  const steer = (session: string, text: string) => parent(session).startUpdate(MESSAGE_UPDATE, {
    args: [{ id: crypto.randomUUID(), text }], waitForStage: "ACCEPTED",
  });
  const waitFor = (events: SessionOutput[], type: SessionOutput["type"]) =>
    expect.poll(() => events.some((event) => event.type === type), { timeout: 8_000 }).toBe(true);

  test("fans out to fresh hidden children and returns text and validated data in request order", async () => {
    const output = await run("fan-out", `
      console.log("start");
      await ctx.progress({ stage: "start", agents: Object.keys(ctx.agents) });
      const replies = await Promise.all([
        ctx.agent("reviewer", {
          message: "say plain reply",
          files: [{ url: "https://example.test/report.pdf", mediaType: "application/pdf" }],
        }),
        ctx.agent("reviewer", {
          message: 'call eve__reply {"count":2}',
          outputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
        }),
      ]);
      console.log("end");
      return replies;
    `);
    expect(output.filter(({ type }) => type === "child.opened")).toHaveLength(2);
    expect(output).toContainEqual(expect.objectContaining({
      type: "call.progress", output: { stage: "start", agents: ["resumable", "reviewer"] },
    }));
    expect(output).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "foreground", output: { result: ["plain reply", { count: 2 }], logs: ["start", "end"] },
    }));
    expect(childModel.doStreamCalls.some(({ prompt }) => JSON.stringify(prompt).includes("https://example.test/report.pdf"))).toBe(true);

    const projection = [];
    const items = async function* () {
      for (const [offset, data] of output.entries()) yield { topic: EVENTS_TOPIC, data, offset };
    };
    for await (const event of sessionEvents({ sessionId: "fan-out", turnId: "turn", channel: { name: "test", offset: 0 } }, items())) {
      projection.push(event);
    }
    expect(projection).toContainEqual(expect.objectContaining({
      type: "call.progress", data: { callId: expect.any(String), output: { stage: "start", agents: ["resumable", "reviewer"] } },
    }));
  }, 20_000);

  test("ten finished program children leave an idle task available to resume", async () => {
    const session = "retain-idle";
    const delegate = (taskId?: string) => collect(sendMessage(env.client, {
      ...ref(session),
      text: `call resumable ${JSON.stringify({ message: taskId === undefined ? "say first reply" : "say resumed reply", taskId })}`,
    }));
    const initial = await delegate();
    const idle = initial.find((event) => event.type === "task.started");
    expect(idle).toMatchObject({ kind: "agent", name: "resumable" });
    const binding = (taskId: string) => parent(session).query<
      { binding: ChildBinding; status: string } | undefined, [{ taskId: string; owner: string }]
    >(TASK_BINDING_QUERY, { taskId, owner: "null" });
    expect(await binding(idle!.taskId)).toMatchObject({ status: "idle" });

    const output = await run(session, `
      for (let i = 0; i < 10; i++) await ctx.agent("reviewer", { message: "say program child" });
      return "done";
    `);
    expect(output).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "foreground", output: "done" }));
    const ended = output.filter((event) => event.type === "task.ended");
    expect(ended).toHaveLength(10);
    for (const task of ended) {
      expect(task).toMatchObject({ outcome: "completed" });
      expect(await binding(task.taskId)).toBeUndefined();
    }
    expect(await binding(idle!.taskId)).toMatchObject({ status: "idle" });
    const resumed = await delegate(idle!.taskId);
    expect(resumed.some((event) => event.type === "child.opened")).toBe(false);
    expect(resumed).toContainEqual(expect.objectContaining({
      type: "call.settled", taskId: idle!.taskId, outcome: "completed", output: "resumed reply",
    }));
  }, 30_000);

  test("delivers the full 16 KiB JSON-encoded child reply and rejects larger replies", async () => {
    expect(Buffer.byteLength(JSON.stringify(childReply))).toBe(limit.hostValue);
    const reply = await run("whole-child-reply", 'return await ctx.agent("reviewer", { message: "boundary reply" });');
    expect(reply).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "foreground", output: childReply }));
    const oversized = await run("oversized-child-reply", `
      try { await ctx.agent("reviewer", { message: "oversized reply" }); }
      catch (error) { return error.message; }
    `);
    expect(oversized).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "foreground", output: "Host output exceeds 16 KiB.",
    }));
  }, 20_000);

  test("opens one question, rejects a concurrent question, and waits on a durable timer", async () => {
    const output = await run("ask", `
      const [answer, concurrent, timer] = await Promise.all([
        ctx.ask({ prompt: "Continue?", display: "confirmation", options: [{ id: "go", label: "Go" }] }),
        ctx.ask({ prompt: "Another question?" }).catch((error) => error.message),
        ctx.sleep(0.15),
      ]);
      return { answer, concurrent, timer };
    `);
    const question = output.find((event) => event.type === "question.asked");
    expect(question, JSON.stringify(output)).toMatchObject({ question: { prompt: "Continue?", display: "select" } });
    const resumed = await collect(answerQuestion(env.client, { ...ref("ask"), callId: question!.callId, answer: "go" }));
    expect(resumed.filter(({ type }) => type === "question.asked")).toHaveLength(0);
    expect(resumed).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "foreground",
      output: { answer: { status: "answered", optionId: "go" }, concurrent: expect.stringMatching(/already waits/), timer: { waitedSeconds: 0.15 } },
    }));
  }, 20_000);

  test("answers a question from a task-mode program and delivers its result", async () => {
    const session = "task-ask";
    const initial = await run(session, `
      return await ctx.ask({ prompt: "What should the background task do?" });
    `, "workflow");
    const task = initial.find((event) => event.type === "task.started");
    const question = initial.find((event) => event.type === "question.asked");
    expect(task).toMatchObject({ kind: "tool", name: "workflow" });
    expect(question).toMatchObject({ question: { prompt: "What should the background task do?" } });

    const resumed = await collect(answerQuestion(env.client, {
      ...ref(session), callId: question!.callId, answer: "Check the report",
    }));
    expect(resumed.some((event) => event.type === "question.asked")).toBe(false);
    expect(resumed).toContainEqual(expect.objectContaining({
      type: "call.settled", taskId: task!.taskId, outcome: "completed",
      output: { status: "answered", text: "Check the report" },
    }));
    expect(resumed).toContainEqual(expect.objectContaining({
      type: "task.ended", taskId: task!.taskId, outcome: "completed",
    }));
  }, 20_000);

  test.each(["foreground", "workflow"])("steering keeps one live task and one result for %s", async (tool) => {
    const events: SessionOutput[] = [];
    const session = `steer-${tool}`;
    const program = run(session, `
      await ctx.progress("waiting");
      await ctx.sleep(3);
      return "program completed";
    `, tool, events);
    await waitFor(events, "call.progress");
    const update = await steer(session, "say steering received");
    await program;
    await update.result();
    const started = events.filter((event) => event.type === "task.started");
    expect(started).toHaveLength(1);
    const taskId = started[0]!.taskId;
    expect(events.filter((event) => event.type === "call.progress")).toHaveLength(1);
    const steered = rootModel.doStreamCalls.find(({ prompt }) => {
      const text = JSON.stringify(prompt);
      return text.includes(taskId) && text.includes("say steering received") && !text.includes("<task_result id=");
    });
    expect(steered).toBeDefined();
    expect(events).toContainEqual(expect.objectContaining({ type: "tool.result", tool, output: expect.stringContaining("Started task " + taskId) }));
    expect(events.filter((event) => event.type === "call.settled")).toMatchObject([
      { taskId, outcome: "completed", output: "program completed" },
    ]);
    const messages = await getMessages(env.client, ref(session));
    expect(messages.filter(({ role, content }) => role === "user" && typeof content === "string" &&
      content.startsWith(`<task_result id="${taskId}"`))).toHaveLength(1);
    const history = await parent(session).fetchHistory();
    expect(history.events?.filter(({ activityTaskScheduledEventAttributes: activity }) =>
      activity?.activityType?.name === "runWorkflowProgramStep")).toHaveLength(2);
  }, 20_000);

  test.each(["program-step", "program-prepare"])("%s keeps a background program's offering across model steps", async (agent) => {
    const output = await collect(sendMessage(env.client, {
      agent, session: "keep-offering",
      text: "call workflow " + JSON.stringify({ js: `
        await ctx.sleep(2);
        return await ctx.agent("reviewer", { message: "say reviewed" });
      ` }),
    }));
    const receiptStep = output.findIndex((event) => event.type === "text.delta");
    const opened = output.findIndex((event) => event.type === "child.opened");
    expect(receiptStep, JSON.stringify(output)).toBeGreaterThan(-1);
    expect(opened, JSON.stringify(output)).toBeGreaterThan(receiptStep);
    expect(output.filter((event) => event.type === "call.settled" && event.outcome === "completed" && "output" in event && event.output === "reviewed"))
      .toHaveLength(2);
  });

  test.each(["bash", "report", "chart"])("steers standalone %s before completion and preserves the model view", async (tool) => {
    const target = { agent: "standalone", session: `steer-${tool}` };
    const events: SessionOutput[] = [];
    const input = tool === "bash" ? { command: "sleep 3; echo finished" } : {};
    const turn = collect(sendMessage(env.client, { ...target, text: `call ${tool} ${JSON.stringify(input)}` }), events);
    await waitFor(events, "tool.call");
    const update = await env.client.workflow.getHandle(sessionWorkflowId(target)).startUpdate(MESSAGE_UPDATE, {
      args: [{ id: crypto.randomUUID(), text: "say steering received" }], waitForStage: "ACCEPTED",
    });
    await turn;
    await update.result();
    const started = events.filter((event) => event.type === "task.started");
    expect(started).toHaveLength(1);
    const taskId = started[0]!.taskId;
    const reply = events.findIndex((event) => event.type === "text.delta");
    expect(reply).toBeGreaterThan(-1);
    expect(events.findIndex((event) => event.type === "task.ended")).toBeGreaterThan(reply);
    expect(events.filter((event) => event.type === "call.settled")).toMatchObject([{
      outcome: "completed", taskId,
      output: tool === "bash" ? "finished\n" : tool === "chart" ? { type: "tool-artifact-result", result: "chart ready" } : { count: 1, sleep: { waitedSeconds: 3 }, private: "client only" },
    }]);
    const messages = await getMessages(env.client, target);
    const results = messages.filter(({ role, content }) => role === "user" && typeof content === "string" &&
      content.startsWith(`<task_result id="${taskId}"`));
    expect(results).toHaveLength(1);
    expect(results[0]!.content).toContain(
      tool === "bash" ? "finished" : tool === "chart" ? ">Sales by month\n[file: image/png]</task_result>" : "report 1",
    );
    expect(JSON.stringify(messages)).not.toContain("client only");
  }, 20_000);

  test.each(["parallel", "steered"])("%s bash calls share the sandbox without waiting for each other", async (kind) => {
    const target = { agent: "standalone", session: `overlap-${kind}` };
    const meet = (own: string, other: string) =>
      `touch ${own}; for i in $(seq 1 60); do if [ -f ${other} ]; then echo met; exit 0; fi; sleep 0.1; done; echo alone`;
    const events: SessionOutput[] = [];
    const calls = kind === "parallel"
      ? "parallel " + JSON.stringify([["bash", { command: meet("a", "b") }], ["bash", { command: meet("b", "a") }]])
      : "call bash " + JSON.stringify({ command: meet("a", "b") });
    const turn = collect(sendMessage(env.client, { ...target, text: calls }), events);
    if (kind === "steered") {
      const send = (text: string) => env.client.workflow.getHandle(sessionWorkflowId(target)).startUpdate(MESSAGE_UPDATE, {
        args: [{ id: crypto.randomUUID(), text }], waitForStage: "ACCEPTED",
      });
      await waitFor(events, "tool.call");
      const first = await send("say change of plans");
      await waitFor(events, "task.started");
      const second = await send("call bash " + JSON.stringify({ command: meet("b", "a") }));
      await Promise.all([first.result(), second.result()]);
    }
    await turn;
    expect(events.flatMap((event) => "output" in event ? [event.output] : [])
      .filter((output) => output === "met\n" || output === "alone\n")).toEqual(["met\n", "met\n"]);
  }, 30_000);

  test.each(["foreground", "workflow"])("cancels %s through its task receipt", async (tool) => {
    const events: SessionOutput[] = [];
    const session = `task-cancel-${tool}`;
    const program = run(session, 'await ctx.progress("waiting"); return await ctx.sleep(80);', tool, events);
    await waitFor(events, "call.progress");
    const first = await steer(session, "say change of plans");
    await waitFor(events, "task.started");
    const task = events.find((event) => event.type === "task.started");
    expect(task).toMatchObject({ kind: "tool" });
    const update = await steer(session, `call eve__task_cancel ${JSON.stringify({ taskId: task!.taskId })}`);
    await Promise.all([first.result(), update.result()]);
    expect(await program).toContainEqual(expect.objectContaining({ type: "task.ended", outcome: "cancelled", taskId: task!.taskId }));
  }, 20_000);

  test("cancelling a turn closes the program's running child", async () => {
    const events: SessionOutput[] = [];
    const program = run("turn-cancel", 'return await ctx.agent("reviewer", { message: "hang" });', "workflow", events);
    await waitFor(events, "child.opened");
    const child = events.find((event) => event.type === "child.opened")!;
    const found = await parent("turn-cancel").query<{ binding: ChildBinding }, [{ childId: string; callId: string; owner: string }]>(TASK_BINDING_QUERY, {
      childId: child.sessionId, callId: child.owner.callId, owner: "null",
    });
    await cancelTurn(env.client, ref("turn-cancel"));
    expect(await program).toContainEqual(expect.objectContaining({ type: "turn.cancelled" }));
    const handle = env.client.workflow.getHandle(found.binding.workflowId);
    await expect.poll(async () => (await handle.describe()).status.name, { timeout: 8_000 }).not.toBe("RUNNING");
    const history = await handle.fetchHistory();
    expect(history.events?.some(({ workflowExecutionSignaledEventAttributes }) =>
      workflowExecutionSignaledEventAttributes?.signalName === "teve.tasks.close.v1")).toBe(true);
  }, 20_000);

  test("resumes after a replacement worker takes over an already settled child call", async () => {
    const events: SessionOutput[] = [];
    const program = run("restart", `
      return await Promise.all([
        ctx.agent("reviewer", { message: "say restart-child-reply" }),
        ctx.sleep(4),
      ]);
    `, "workflow", events);
    await waitFor(events, "call.settled");
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", output: "restart-child-reply" }));
    await stopWorker();
    const history = await parent("restart").fetchHistory();
    const steps = history.events?.filter(({ activityTaskScheduledEventAttributes }) =>
      activityTaskScheduledEventAttributes?.activityType?.name === "runWorkflowProgramStep");
    expect(steps).toHaveLength(1);
    if (process.env.TEVE_RECORD_T6 === "1") {
      writeFileSync(new URL("./fixtures/histories/t6-program-paused.json", import.meta.url), historyToJSON(history));
    }
    await startWorker();
    expect(await program).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: ["restart-child-reply", { waitedSeconds: 4 }],
    }));
    expect(childModel.doStreamCalls.filter(({ prompt }) => JSON.stringify(prompt).includes("say restart-child-reply"))).toHaveLength(1);
    const after = await parent("restart").fetchHistory();
    expect(after.events?.filter(({ activityTaskScheduledEventAttributes }) =>
      activityTaskScheduledEventAttributes?.activityType?.name === "admitChild")).toHaveLength(1);
  }, 25_000);

  test("the program deadline withdraws a nested question so the next message starts a turn", async () => {
    const clock = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const timerWorker = await createTeveWorker({ root, connection: clock.nativeConnection, provider });
      await timerWorker.runUntil(async () => {
        const session = ref("program-question-deadline");
        const js = 'return await tools.ask_question({ question: "Which report?" });';
        const initial = await collect(sendMessage(clock.client, {
          ...session, text: `call toolbox ${JSON.stringify({ js })}`, auth: caller, approvals: true,
        }));
        const question = initial.find((event) => event.type === "question.asked");
        expect(question).toBeDefined();
        const offset = await sessionStreamOffset(clock.client, session);
        await clock.sleep(limit.elapsedMs + 1000);
        const ended = await collect(streamTurn(clock.client, session, offset));
        expect(ended).toContainEqual(expect.objectContaining({
          type: "interaction.settled", interactionId: question!.callId, outcome: "withdrawn",
        }));
        expect(JSON.stringify(ended)).toContain("PROGRAM_DEADLINE");
        const handle = clock.client.workflow.getHandle(sessionWorkflowId(session));
        expect(await handle.query(OPEN_QUESTION_QUERY)).toBeNull();
        expect((await collect(sendMessage(clock.client, { ...session, text: "say Fresh message", auth: caller }))).at(-1))
          .toMatchObject({ type: "turn.end", text: "Fresh message" });
      });
    } finally {
      await clock.teardown();
    }
  }, 30_000);

  test("a program that requests a deferred workflow gets a settled failure", async () => {
    const command = 'return await tools.teve__tool({name: "deferred_review", input: {}});';
    const events = await run("program-deferred-workflow", command, "toolbox");
    const failed = events.filter((event) => event.type === "tool.error").find((event) => event.tool === "deferred_review");
    expect(failed).toMatchObject({ message: "Workflow tools cannot run inside a program." });
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", callId: failed!.callId, outcome: "failed" }));
  });

  test("steering withdraws a program sign-in and lets a later call open another", async () => {
    const session = "program-sign-in-steered";
    const command = 'return await tools.teve__tool({name: "tracker__list_issues", input: {}});';
    const observed: SessionOutput[] = [];
    const initial = run(session, command, "toolbox", observed);
    await expect.poll(() => observed.find((event) => event.type === "signin.asked" || event.type === "turn.end"),
      { timeout: 8_000 }).toBeDefined();
    expect(observed.find((event) => event.type === "signin.asked"), JSON.stringify(observed)).toBeDefined();
    const first = observed.find((event) => event.type === "signin.asked")!;
    const update = await parent(session).startUpdate(MESSAGE_UPDATE, {
      args: [{ id: "change-direction", text: "say Fresh direction", auth: caller, interactionTransport: "direct" }],
      waitForStage: "ACCEPTED",
    });
    expect(await update.result()).toMatchObject({ type: "reply" });
    expect(await initial).toContainEqual(expect.objectContaining({
      type: "signin.settled", attemptId: first.attemptId, outcome: "withdrawn",
    }));
    expect(observed.some((event) => event.type === "task.started")).toBe(false);
    const retried: SessionOutput[] = [];
    const next = run(session, command, "toolbox", retried);
    await waitFor(retried, "signin.asked");
    expect(retried.find((event) => event.type === "signin.asked")?.attemptId).not.toBe(first.attemptId);
    await cancelTurn(env.client, { ...ref(session), auth: caller });
    await next;
  }, 20_000);

  test("cancelling a program task withdraws its question", async () => {
    const session = "cancel-program-question";
    const initial = await run(session, `
      return await Promise.all([
        ctx.ask({ prompt: "Proceed?", display: "select", allowFreeform: false,
          options: [{ id: "yes", label: "Yes" }] }),
        ctx.sleep(60),
      ]);
    `, "workflow");
    const task = initial.find((event) => event.type === "task.started")!;
    const question = initial.find((event) => event.type === "question.asked")!;
    expect(question).toBeDefined();
    const offset = await sessionStreamOffset(env.client, ref(session));
    const update = await steer(session, `call eve__task_cancel ${JSON.stringify({ taskId: task.taskId })}`);
    await update.result();
    const ended = await collect(streamTurn(env.client, ref(session), offset));
    expect(ended).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: question.callId, outcome: "withdrawn",
    }));
    expect(ended).toContainEqual(expect.objectContaining({
      type: "task.ended", taskId: task.taskId, outcome: "cancelled",
    }));
    expect(await parent(session).query(OPEN_QUESTION_QUERY)).toBeNull();
  }, 20_000);

  test("a program that throws after its question resolves leaves no prompt open", async () => {
    const session = "program-question-failed";
    const output = await run(session, `
      await tools.ask_question({ question: "Which report?" });
      throw new Error("program failed after the answer");
    `, "toolbox");
    const question = output.find((event) => event.type === "question.asked")!;
    expect(question).toBeDefined();
    expect(JSON.stringify(await collect(answerQuestion(env.client, {
      ...ref(session), callId: question.callId, answer: "Quarterly",
    })))).toContain("program failed after the answer");
    expect(await parent(session).query(OPEN_QUESTION_QUERY)).toBeNull();
  }, 20_000);

  test("a program waits for approval and receives the raw tool result with a stable call ID", async () => {
    const key = Symbol.for("teve.test.program-executions");
    const before = Number(Reflect.get(globalThis, key) ?? 0);
    for (const optionId of ["deny", "approve"] as const) {
      const session = `program-${optionId}`;
      const output = await run(session, `
        try { return await tools.guarded({}); }
        catch (error) { return error.message; }
      `, "toolbox");
      const program = output.find((event) => event.type === "tool.call");
      expect(program).toMatchObject({ tool: "toolbox" });
      const call = output.filter((event) => event.type === "call.requested").find((event) => event.capability.name === "guarded");
      expect(call?.callId).toMatch(new RegExp(`^${program!.callId}:\\d+$`));
      const request = output.find((event) => event.type === "interaction.opened")!;
      expect(request).toMatchObject({ request: { kind: "approval" } });
      expect(Number(Reflect.get(globalThis, key) ?? 0)).toBe(before);
      if (optionId === "approve") {
        await stopWorker();
        await startWorker();
        expect(await pendingInteractions(env.client, ref(session), caller)).toEqual([
          expect.objectContaining({ interactionId: request.interactionId, subject: { callId: call!.callId } }),
        ]);
      }
      const offset = await sessionStreamOffset(env.client, ref(session));
      const receipt = await respond(env.client, {
        ...ref(session), auth: caller, answers: [{ interactionId: request.interactionId, optionId }],
      });
      const completed = await collect(streamTurn(env.client, ref(session), offset, receipt.deliveryId));
      if (optionId === "deny") {
        expect(completed).toContainEqual(expect.objectContaining({
          type: "tool.result", tool: "toolbox", output: expect.stringContaining("denied"),
        }));
      } else {
        expect(completed).toContainEqual(expect.objectContaining({
          type: "tool.result", tool: "toolbox",
          output: { raw: 42, callId: call!.callId },
        }));
      }
    }
    expect(Reflect.get(globalThis, key)).toBe(before + 1);
  }, 20_000);

  test("a nested Code Mode tool can read its invoking model step", async () => {
    const session = ref("program-tool-step");
    const opening = 'call toolbox {"js":"return await tools.who_called({readStep: true});"}';
    const output = await collect(sendMessage(env.client, {
      ...session, text: opening, auth: caller, approvals: true, context: ["z".repeat(32_000)],
    }));
    expect(output).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "toolbox", output: { contextLength: 32_000, opening },
    }));
  });

  test.each(["approve", "cancel"] as const)("steers Code Mode with an open inner approval and can %s it once", async (action) => {
    const session = `steer-inner-approval-${action}`;
    const key = Symbol.for("teve.test.program-executions");
    const before = Number(Reflect.get(globalThis, key) ?? 0);
    const initial = await run(session, "return await tools.guarded({readStep: true});", "toolbox");
    const outer = initial.find((event) => event.type === "tool.call")!;
    const request = initial.find((event) => event.type === "interaction.opened")!;
    const inner = initial.filter((event) => event.type === "call.requested").find((event) => event.capability.name === "guarded")!;
    expect(outer.tool).toBe("toolbox");
    expect(inner.capability).toMatchObject({ name: "guarded", label: "Read guarded value" });
    expect(initial).toContainEqual(expect.objectContaining({
      type: "call.requested", callId: outer.callId, capability: { kind: "tool", name: "toolbox", label: "Run toolbox" },
    }));
    expect(request).toMatchObject({ subject: { callId: inner.callId }, request: { kind: "approval" } });

    const offset = await sessionStreamOffset(env.client, ref(session));
    const followup = `say Steering before ${action}`;
    const post = (text: string, turnPolicy: "steer" | "queue" = "steer") => parent(session).startUpdate(MESSAGE_UPDATE, {
      args: [{ id: crypto.randomUUID(), text, auth: caller, interactionTransport: "direct", turnPolicy }],
      waitForStage: "ACCEPTED",
    });
    const update = await post(followup);
    const followupPrompt = () => rootModel.doStreamCalls.find(({ prompt }) => JSON.stringify(prompt).includes(followup));
    await expect.poll(followupPrompt, { timeout: 8_000 }).toBeDefined();
    const prompt = followupPrompt()!.prompt;
    const receipt = prompt.flatMap((message) => message.role === "tool" ? message.content : [])
      .find((part) => part.type === "tool-result" && part.toolCallId === outer.callId);
    expect(receipt).toMatchObject({ output: { type: "text", value: expect.stringContaining("Started task ") } });
    const taskId = /^Started task ([\w-]+)\. Its result will arrive in a <task_result> message\.$/
      .exec(receipt?.type === "tool-result" && receipt.output.type === "text" ? receipt.output.value : "")![1]!;
    const note = prompt.flatMap((message) => message.role === "user" ? message.content : [])
      .find((part) => part.type === "text" && part.text.startsWith("[Tasks]"));
    expect(note).toMatchObject({ text: expect.stringContaining(
      `<task id="${taskId}" tool="toolbox" status="waiting_on_person" waitingOn="approval"/>`,
    ) });
    expect(await pendingInteractions(env.client, ref(session), caller)).toEqual([
      expect.objectContaining({ interactionId: request.interactionId, subject: { callId: inner.callId } }),
    ]);
    expect(Number(Reflect.get(globalThis, key) ?? 0)).toBe(before);
    expect(await getTurnState(env.client, ref(session))).toMatchObject({
      waitingOn: ["approval", "tasks"], workingTasks: [{ id: taskId, tool: "toolbox", label: "Run toolbox" }],
    });

    const response = {
      ...ref(session), auth: caller, deliveryId: `decision-${action}`,
      answers: [{ interactionId: request.interactionId, optionId: "approve" }],
    };
    const queued = action === "approve" ? await post("say Queued after approval", "queue") : undefined;
    if (action === "approve") {
      await stopWorker();
      await startWorker();
      const receipt = await respond(env.client, response);
      expect(await respond(env.client, response)).toEqual(receipt);
    } else {
      const cancel = await post(`call eve__task_cancel ${JSON.stringify({ taskId })}`);
      await cancel.result();
      await expect(respond(env.client, response)).rejects.toThrow();
    }
    await update.result();
    const events = await collect(streamTurn(env.client, ref(session), offset));
    if (queued !== undefined) {
      expect(await queued.result()).toMatchObject({ type: "reply", text: "Queued after approval" });
      expect(events).not.toContainEqual(expect.objectContaining({ type: "message.user", text: "say Queued after approval" }));
    }
    expect(events.filter((event) => event.type === "task.started")).toMatchObject([{ taskId }]);
    expect(events.filter((event) => event.type === "interaction.settled" && event.interactionId === request.interactionId))
      .toMatchObject([{ outcome: action === "approve" ? "accepted" : "interrupted" }]);
    expect(events.filter((event) => event.type === "call.settled" && event.callId === inner.callId))
      .toMatchObject([action === "approve" ? { outcome: "completed", label: "Read complete" } : { outcome: "interrupted" }]);
    expect(events.filter((event) => event.type === "call.settled" && event.callId === outer.callId))
      .toMatchObject([{ taskId, outcome: action === "approve" ? "completed" : "interrupted" }]);
    expect(events.filter((event) => event.type === "task.ended" && event.taskId === taskId))
      .toMatchObject([{ outcome: action === "approve" ? "completed" : "cancelled" }]);
    expect(await pendingInteractions(env.client, ref(session), caller)).toEqual([]);
    expect(Number(Reflect.get(globalThis, key) ?? 0)).toBe(before + Number(action === "approve"));
    const messages = await getMessages(env.client, ref(session));
    const results = messages.filter(({ role, content }) => role === "user" && typeof content === "string" &&
      content.startsWith(`<task_result id="${taskId}"`));
    expect(results).toHaveLength(1);
    expect(results[0]!.content).toContain(action === "approve" ? '"raw":42' : "cancelled by the parent model");
  }, 20_000);

  test("only allowed tools appear in the program and sandbox activities serialize", async () => {
    const output = await run("program-catalog", `
      const matches = await search({ query: "current sandbox" });
      const writes = await Promise.all([tools.write_counter({number: 1}), tools.write_counter({number: 2})]);
      let denied;
      try { await __teve.tool(JSON.stringify({ target: "no_reply", input: {} })); }
      catch (error) { denied = error.message; }
      return { names: Object.keys(tools), writes, matches: matches.results.map((result) => result.tool), denied };
    `, "toolbox");
    const result = output.find((event) => event.type === "tool.result" && event.tool === "toolbox");
    expect(result).toMatchObject({
      output: { writes: [1, 2], matches: ["write_counter"], denied: expect.stringContaining("not in the program catalog") },
    });
    expect(result && "output" in result && result.output).toMatchObject({
      names: ["teve__search", "teve__tool", "ask_question", "bash", "edit_file", "guarded", "malformed", "read_file", "sleep", "who_called", "write_counter", "write_file"],
    });
    const invalid = await run("program-invalid-output", `
      try { return await tools.malformed({}); }
      catch (error) { return error.message; }
    `, "toolbox");
    expect(invalid).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "toolbox", output: expect.stringContaining("InvalidToolOutput"),
    }));
    const restricted = await run("program-no-tool-bindings", `
      let refused = false;
      try { await __teve.tool(JSON.stringify({ target: "guarded", input: {} })); }
      catch { refused = true; }
      return [typeof tools, typeof search, refused];
    `);
    expect(restricted).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "foreground", output: ["undefined", "undefined", true],
    }));
  }, 20_000);

  test("requires a current signing key for a workflow tool when the agent loads", async () => {
    const fixture = copyFixture("reply-to");
    const tool = path.join(fixture, "agents", "main", "tools", "workflow.ts");
    try {
      vi.stubEnv(keyEnv, undefined);
      await expect(new AgentRegistry(fixture).load()).resolves.toEqual([]);
      writeFileSync(tool, 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
      vi.stubEnv(previousKeyEnv, key);
      expect((await new AgentRegistry(fixture).load()).join()).toMatch(/workflow\(\) requires TEVE_CODE_MODE_SIGNING_KEY/);
      vi.stubEnv(keyEnv, key);
      vi.stubEnv(previousKeyEnv, "short");
      expect((await new AgentRegistry(fixture).load()).join()).toMatch(/TEVE_CODE_MODE_PREVIOUS_SIGNING_KEY must contain at least 32 bytes/);
      vi.stubEnv(previousKeyEnv, undefined);
      await expect(new AgentRegistry(fixture).load()).resolves.toEqual([]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  test("refuses unsupported factory modes at agent load", async () => {
    const invalid = copyFixture("reply-to");
    const main = path.join(invalid, "agents", "main");
    const tool = path.join(main, "tools", "workflow.ts");
    try {
      writeFileSync(tool, 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow({ tools: true });');
      expect((await new AgentRegistry(invalid).load()).join()).toMatch(/tools: true.*requires mode: "execute"/);
      writeFileSync(tool, 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
      writeFileSync(path.join(main, "agent.ts"), 'export default { model: "root", harness: "claude-code" };');
      expect((await new AgentRegistry(invalid).load()).join()).toMatch(/workflow\(\) requires the native harness/);
    } finally {
      rmSync(invalid, { recursive: true, force: true });
    }
  });
});

function fixtureStep(input: ProgramStepInput): ProgramStepResult {
  const { step, programId: scenario } = input;
  const records = { logs: [], progress: [], completedHostCalls: 0 };
  const complete = (result: ProgramHostOutcome[] | string): ProgramStepResult => ({ ...records, status: "completed", result });
  const sleep = (index: number): ProgramHostRequest => ({ index, kind: "sleep", seconds: 1 });
  const pending = (requests = [sleep(step)], continuation = "fixture", extra = {}): ProgramStepResult =>
    ({ ...records, status: "interrupted", requests, continuation, ...extra });
  switch (scenario) {
    case "result-envelope": return complete("x".repeat(limit.envelope));
    case "result": return complete("x".repeat(limit.hostValue));
    case "continuation": return pending([sleep(0)], "x".repeat(limit.continuation + 1));
    case "resume-envelope": return step === 0 ? pending() : pending([sleep(1)], "x".repeat(limit.continuation - 1024));
    case "concurrency": return pending(Array.from({ length: 5 }, (_, i) => sleep(i)));
    case "host-count": return pending(Array.from({ length: 4 }, (_, i) => sleep(step * 4 + i)));
    case "agent-count": return pending([0, 1].map((index) => ({ index, kind: "agent", target: "a", input: { message: "test" } })));
    case "host-input": return pending([{ index: 0, kind: "agent", target: "a", input: { message: "x".repeat(limit.hostValue) } }]);
    case "retry-resume": return "outcomes" in input ? complete([...input.outcomes]) : pending();
    case "host-output": return "outcomes" in input ? complete([...input.outcomes]) : pending();
    case "progress-count": return pending([sleep(step)], "fixture", {
      progress: Array.from({ length: step === 0 ? limit.progress : 1 }, (_, i) => ({ index: i, update: null })),
    });
    case "progress-value": return pending([sleep(0)], "fixture", { progress: [{ index: 0, update: "x".repeat(limit.progressValue) }] });
    case "logs": return pending([sleep(0)], "fixture", { logs: ["x".repeat(limit.logs)] });
    default: return pending();
  }
}

test("the Temporal driver enforces its budgets and retries with the same outcomes", async () => {
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal({
    ...(cli && { server: { executable: { type: "existing-path", path: cli } } }),
  });
  try {
    const taskQueue = "code-mode-limits";
    const retries: ProgramStepInput[] = [];
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: fileURLToPath(new URL("./fixtures/code-mode/driver.ts", import.meta.url)),
      activities: {
        runWorkflowProgramStep(input: ProgramStepInput) {
          if (input.programId === "retry-resume" && "outcomes" in input) {
            retries.push(input);
            if (Context.current().info.attempt === 1) throw new RunConcurrencyError(1);
          }
          return fixtureStep(input);
        },
      },
    });
    await worker.runUntil(async () => {
      const execute = (scenario: string) => env.client.workflow.execute("testCodeModeDriver", {
        taskQueue, workflowId: `driver-${scenario}`, args: [scenario],
      });
      const cases = [
        ["source", "PROGRAM_SOURCE_LIMIT", 0],
        ["input-envelope", "PROGRAM_ENVELOPE_LIMIT", 0],
        ["result-envelope", "PROGRAM_ENVELOPE_LIMIT", 0],
        ["result", "PROGRAM_OUTPUT_LIMIT", 0],
        ["continuation", "PROGRAM_CONTINUATION_LIMIT", 0],
        ["resume-envelope", "PROGRAM_ENVELOPE_LIMIT", 1],
        ["concurrency", "PROGRAM_CONCURRENCY_LIMIT", 0],
        ["host-count", "PROGRAM_HOST_LIMIT", 16],
        ["agent-count", "PROGRAM_SUBAGENT_LIMIT", 0],
        ["host-input", "PROGRAM_HOST_VALUE_LIMIT", 0],
        ["progress-count", "PROGRAM_PROGRESS_LIMIT", 1],
        ["progress-value", "PROGRAM_PROGRESS_LIMIT", 0],
        ["logs", "PROGRAM_LOG_LIMIT", 0],
        ["history", "PROGRAM_HISTORY_LIMIT", 1],
      ] as const;
      for (const [scenario, code, dispatched] of cases) {
        expect(await execute(scenario), scenario).toEqual({
          dispatched, error: expect.stringMatching(new RegExp(`${code}: .*completedHostCalls: ${dispatched}`, "s")),
        });
      }
      expect(await execute("host-output")).toEqual({
        dispatched: 1, output: [{ index: 0, status: "failed", error: "Host output exceeds 16 KiB." }],
      });
      expect(await execute("retry-resume")).toEqual({
        dispatched: 1, output: [{ index: 0, status: "completed", output: null }],
      });
      expect(retries).toHaveLength(2);
      expect(retries[0]).toEqual(retries[1]);
      expect(await execute("elapsed")).toEqual({
        dispatched: 1, error: expect.stringMatching(/PROGRAM_DEADLINE: .*completedHostCalls: 0/),
      });
    });
  } finally {
    await env.teardown();
  }
}, 25_000);
