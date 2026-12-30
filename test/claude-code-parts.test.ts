import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { checkClaudeCredential } from "../src/claude-code/check.js";
import { limitWindows } from "../src/claude-code/credentials.js";
import { claudeEnv, credentialEnv, credentialProblem, nativeModelId } from "../src/claude-code/env.js";
import { TurnInput } from "../src/claude-code/input.js";
import { createScriptedClaudeSdk, LIMIT_REACHED, LIMITED_TOKEN } from "./claude-sdk.js";
import { finishedTurn, openCalls, recoveryNote } from "../src/claude-code/recovery.js";
import { ClaudeMedia } from "../src/claude-code/media.js";
import { storeToolArtifact, type ToolArtifactObject, type ToolArtifactStore } from "../src/tool-artifacts.js";
import { claudeImageMarker } from "../src/tool-media-ref.js";
import { WorkflowTranscript } from "../src/claude-code/transcript.js";
import {
  type ClaudeSdk,
  claudeEffort,
  createLimiter,
  inputTokens,
  isInFlightUpdateLimitError,
  isTransientWorkflowRpcError,
  retryWorkflowRpc,
  WORKFLOW_RPC_RETRY,
} from "../src/claude-code/turn.js";
import { agentSdkProblem, CLAUDE_AGENT_SDK, CLAUDE_AGENT_SDK_VERSION } from "../src/claude-code/versions.js";
import { catalogToolManifests, CALL_TOOL_NAME, SEARCH_TOOL_NAME } from "../src/connections/catalog.js";
import { AgentRegistry } from "../src/loader.js";
import { SANDBOX_TOOLS } from "../src/sandbox/builtin-tools.js";
import { glob } from "../src/tools/glob.js";
import { grep } from "../src/tools/grep.js";
import { readFile } from "../src/tools/read_file.js";
import { readTask } from "../src/tools/read_task.js";
import { webFetch } from "../src/tools/web_fetch.js";
import { type ClaudeTranscriptLine, MAX_TOOL_RESULT_CHARS } from "../src/types.js";
import { copyFixture } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

const user = (uuid: string, content: unknown = "hello"): ClaudeTranscriptLine => ({
  type: "user",
  uuid,
  message: { role: "user", content },
});
const toolUse = (uuid: string, callId: string): ClaudeTranscriptLine => ({
  type: "assistant",
  uuid,
  message: {
    id: `msg-${uuid}`,
    role: "assistant",
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id: callId, name: "mcp__teve__add", input: { a: 1 } }],
  },
});
const toolResult = (uuid: string, callId: string) => user(uuid, [{ type: "tool_result", tool_use_id: callId, content: "2" }]);
const answer = (uuid: string, text: string, id = `msg-${uuid}`): ClaudeTranscriptLine => ({
  type: "assistant",
  uuid,
  message: { id, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] },
});

test("the installed Agent SDK is the pinned one and has the shape that a turn uses", async () => {
  const manifest = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "..", "package.json"), "utf8")) as {
    devDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
  };
  expect(manifest.devDependencies[CLAUDE_AGENT_SDK]).toBe(CLAUDE_AGENT_SDK_VERSION);
  expect(manifest.peerDependencies[CLAUDE_AGENT_SDK]).toBe(CLAUDE_AGENT_SDK_VERSION);
  expect(agentSdkProblem()).toBeUndefined();
  expect(agentSdkProblem(() => "0.3.1")).toContain(`needs ${CLAUDE_AGENT_SDK} ${CLAUDE_AGENT_SDK_VERSION}, which is installed at 0.3.1`);
  expect(agentSdkProblem(() => undefined)).toContain("which is not installed. Run: pnpm add");

  // This assignment is the check. It fails `pnpm typecheck` when the SDK's functions change.
  const sdk: ClaudeSdk = await import("@anthropic-ai/claude-agent-sdk");
  expect(typeof sdk.query).toBe("function");
});

test("Claude Code gets one credential, and a plan token wins over an API key", () => {
  const options = { home: "/turn", configDir: "/turn/config" };
  const worker = { PATH: "/bin", ANTHROPIC_API_KEY: "key", TEMPORAL_API_KEY: "secret", HTTPS_PROXY: "http://proxy" };

  const withKey = claudeEnv(options, worker);
  expect(withKey).toMatchObject({ ANTHROPIC_API_KEY: "key", HTTPS_PROXY: "http://proxy", HOME: "/turn", PATH: "/bin" });
  expect(withKey.CLAUDE_CONFIG_DIR).toBe("/turn/config");
  expect(withKey.TEMPORAL_API_KEY).toBeUndefined();

  const withBoth = claudeEnv(options, { ...worker, CLAUDE_CODE_OAUTH_TOKEN: "token" });
  expect(withBoth.CLAUDE_CODE_OAUTH_TOKEN).toBe("token");
  expect(withBoth.ANTHROPIC_API_KEY).toBeUndefined();

  expect(credentialProblem(worker)).toBeUndefined();
  expect(credentialProblem({ CLAUDE_CODE_OAUTH_TOKEN: "token" })).toBeUndefined();
  expect(credentialProblem({ PATH: "/bin" })).toContain("claude setup-token");
});

test("A picked credential replaces every credential of the worker's environment", () => {
  const options = { home: "/turn", configDir: "/turn/config" };
  const worker = { PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "worker-plan", ANTHROPIC_API_KEY: "worker-key", ANTHROPIC_BASE_URL: "https://worker.example" };

  const gateway = claudeEnv(options, credentialEnv(worker, { id: "gateway", api: { authToken: "gw", baseUrl: "https://ai-gateway.vercel.sh" } }));
  expect(gateway.ANTHROPIC_AUTH_TOKEN).toBe("gw");
  expect(gateway.ANTHROPIC_BASE_URL).toBe("https://ai-gateway.vercel.sh");
  expect(gateway.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  expect(gateway.ANTHROPIC_API_KEY).toBeUndefined();

  const key = claudeEnv(options, credentialEnv(worker, { id: "key", api: { key: "sk" } }));
  expect(key).toMatchObject({ ANTHROPIC_API_KEY: "sk", ANTHROPIC_BASE_URL: "https://worker.example" });
  expect(key.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();

  const plan = claudeEnv(options, credentialEnv(worker, { id: "plan", token: "picked-plan" }));
  expect(plan.CLAUDE_CODE_OAUTH_TOKEN).toBe("picked-plan");
  expect(plan.ANTHROPIC_API_KEY).toBeUndefined();

  expect(credentialProblem(credentialEnv(worker, { id: "empty", api: {} }))).toContain("needs a credential");
});

test("the windows of a rate-limit event are in milliseconds, with the window that changed", () => {
  expect(
    limitWindows({
      status: "allowed",
      rateLimitType: "seven_day_opus",
      utilization: 0.9,
      resetsAt: 100,
      unifiedWindows: { seven_day: { utilization: 0.65, resetsAt: 200, status: "allowed" } },
    })
  ).toEqual({
    seven_day: { utilization: 0.65, resetsAt: 200_000, status: "allowed" },
    seven_day_opus: { utilization: 0.9, resetsAt: 100_000, status: "allowed" },
  });
  expect(limitWindows({ status: "allowed" })).toEqual({});
});

test("a check of a token is one short request, with the limits that Claude Code reported", async () => {
  const scripted = createScriptedClaudeSdk();
  const sdk = async () => scripted.sdk;
  const session = { load: async () => null, append: async () => undefined };
  const withStore = async () => ({
    query: (params: { prompt: AsyncIterable<unknown>; options?: Record<string, unknown> }) =>
      scripted.sdk.query({ ...params, options: { ...params.options, sessionStore: session, sessionId: "check" } }),
  });

  const fine = await checkClaudeCredential("sk-ant-oat01-fine", { sdk: withStore, env: { PATH: "/bin" } });
  expect(fine).toEqual({
    ok: true,
    status: "allowed",
    windows: {
      five_hour: { utilization: 0.25, resetsAt: 1_795_300_000_000, status: "allowed" },
      seven_day: { utilization: 0.4, resetsAt: 1_795_900_000_000, status: "allowed" },
    },
  });
  const query = scripted.queries.at(-1);
  expect(query?.options).toMatchObject({ model: "claude-haiku-5-5", tools: [], maxTurns: 1, persistSession: false });
  expect(query?.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat01-fine");

  const limited = await checkClaudeCredential(LIMITED_TOKEN, { sdk: withStore, env: { PATH: "/bin" } });
  expect(limited).toMatchObject({ ok: false, error: LIMIT_REACHED, status: "rejected" });
  expect(sdk).toBeDefined();
});

test("a Gateway model ID becomes the ID that Claude Code knows", () => {
  expect(nativeModelId("anthropic/claude-sonnet-4.5")).toBe("claude-sonnet-4-5");
  expect(nativeModelId("claude-opus-5-5")).toBe("claude-opus-5-5");
  expect(nativeModelId("openai/gpt-5")).toBe("openai/gpt-5");
});

test("the transcript reaches the session in order, in messages that Temporal accepts", async () => {
  const sent: { types: string[]; bytes: number }[] = [];
  const transcript = new WorkflowTranscript({
    loaded: [user("u0")],
    send: async (lines, bytes) => {
      sent.push({ types: lines.map((line) => line.type), bytes });
    },
    onFailure: () => undefined,
    coalesceMs: 5,
  });
  const key = { projectKey: "any", sessionId: "s" };
  expect(transcript.hasSession).toBe(true);
  expect(await transcript.load(key)).toHaveLength(1);
  expect(await transcript.load({ ...key, subpath: "subagents/a" })).toBeNull();

  await transcript.append(key, [user("u1")]);
  await transcript.append(key, [answer("a1", "hi")]);
  await transcript.append({ ...key, subpath: "subagents/a" }, [user("sub")]);
  await transcript.flush();
  expect(sent.map((batch) => batch.types)).toEqual([["user", "assistant"]]);
  expect(transcript.hasUser("u1")).toBe(true);
  expect(transcript.hasUser("sub")).toBe(false);

  const filler = (uuid: string): ClaudeTranscriptLine => ({ type: "filler", uuid, text: "f".repeat(200_000) });
  await transcript.append(key, [filler("f1"), filler("f2"), filler("f3")]);
  await transcript.flush();
  expect(sent.slice(1).map((batch) => batch.types)).toEqual([["filler"], ["filler"], ["filler"]]);
  expect(sent.every((batch) => batch.bytes <= 256 * 1024)).toBe(true);
});

test("a tool call waits until the session has the line that made it", async () => {
  const sent: string[][] = [];
  const transcript = new WorkflowTranscript({
    loaded: [],
    send: async (lines) => {
      sent.push(lines.map((line) => line.uuid ?? ""));
    },
    onFailure: () => undefined,
    coalesceMs: 10_000,
  });
  const key = { projectKey: "any", sessionId: "s" };

  let reached = false;
  const barrier = transcript.barrier("call-1", 1_000).then(() => {
    reached = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reached).toBe(false);
  await transcript.append(key, [toolUse("a1", "call-1")]);
  await barrier;
  expect(sent).toEqual([["a1"]]);

  await expect(transcript.barrier("call-2", 20)).rejects.toThrow("call-2 did not arrive within 20 ms");
});

test("the transcript tells a message that joined a turn from one that started a turn", () => {
  const transcript = new WorkflowTranscript({
    loaded: [
      { type: "user", uuid: "first", message: { role: "user", content: "hello" } },
      { type: "attachment", uuid: "line-2", attachment: { type: "queued_command", prompt: "and this", source_uuid: "joined" } },
      { type: "attachment", uuid: "line-3", attachment: { type: "date", date: "2026-11-22" } },
    ],
    send: async () => undefined,
    onFailure: () => undefined,
  });

  expect(transcript.hasUser("first")).toBe(true);
  expect(transcript.folded("first")).toBe(false);
  expect(transcript.hasUser("joined")).toBe(true);
  expect(transcript.folded("joined")).toBe(true);
  expect(transcript.hasUser("line-3")).toBe(false);
});

test("the input of a turn tells a sender when the reader has taken its message", async () => {
  const input = new TurnInput<string>();
  const reader = input[Symbol.asyncIterator]();
  const first = input.push("first");
  const second = input.push("second");
  const taken: string[] = [];
  void first.then(() => taken.push("first"));
  void second.then(() => taken.push("second"));

  expect(await reader.next()).toEqual({ value: "first", done: false });
  await Promise.resolve();
  expect(taken).toEqual([]);
  expect(await reader.next()).toEqual({ value: "second", done: false });
  expect(await first).toBe(true);
  expect(taken).toEqual(["first"]);

  const waiting = reader.next();
  expect(await second).toBe(true);
  const third = input.push("third");
  expect(await waiting).toEqual({ value: "third", done: false });

  const dropped = input.push("dropped");
  input.end();
  expect(await dropped).toBe(false);
  expect(await input.push("late")).toBe(false);
  expect(await reader.next()).toEqual({ value: undefined, done: true });
  expect(await third).toBe(true);
});

test("a transcript that the session refuses stops the turn", async () => {
  const failures: unknown[] = [];
  const transcript = new WorkflowTranscript({
    loaded: [],
    send: async () => {
      throw new Error("The session is gone.");
    },
    onFailure: (error) => failures.push(error),
    coalesceMs: 0,
  });
  await transcript.append({ projectKey: "any", sessionId: "s" }, [user("u1")]);
  await expect(transcript.flush()).rejects.toThrow("did not take the transcript");
  expect(failures).toHaveLength(1);
});

test("a turn that the transcript holds to its end is finished", () => {
  const turn = [user("u0"), answer("a0", "earlier"), user("p1", "next")];
  expect(finishedTurn([...turn, answer("a1", "One. ", "m1"), answer("a2", "Two.", "m1")], "p1")).toEqual({
    text: "One. Two.",
    silent: false,
  });
  expect(finishedTurn([...turn, toolUse("a1", "c1")], "p1")).toBeUndefined();
  expect(finishedTurn([...turn, toolUse("a1", "c1"), toolResult("r1", "c1")], "p1")).toBeUndefined();
  const stopped: ClaudeTranscriptLine = { type: "attachment", uuid: "h1", attachment: { type: "hook_stopped_continuation" } };
  expect(finishedTurn([...turn, toolUse("a1", "c1"), toolResult("r1", "c1"), stopped], "p1")).toEqual({ text: "", silent: true });
  expect(finishedTurn(turn, "p2")).toBeUndefined();
  const failed: ClaudeTranscriptLine = { ...answer("e1", "API Error: 529 Overloaded"), isApiErrorMessage: true };
  expect(finishedTurn([...turn, failed], "p1")).toBeUndefined();
  const thinking: ClaudeTranscriptLine = {
    type: "assistant",
    uuid: "t1",
    message: { id: "m2", role: "assistant", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "Hmm." }] },
  };
  expect(finishedTurn([...turn, thinking], "p1")).toBeUndefined();
  expect(finishedTurn([...turn, thinking, answer("a3", "Done.", "m2")], "p1")).toEqual({ text: "Done.", silent: false });
});

test("the note for a resumed turn says how each open call ended", () => {
  const lines = [user("p1"), toolUse("a1", "c1"), toolResult("r1", "c1"), toolUse("a2", "c2"), toolUse("a3", "c3")];
  const open = openCalls(lines, "p1");
  expect(open.map((call) => call.callId)).toEqual(["c2", "c3"]);

  const note = recoveryNote([
    { ...(open[0] as (typeof open)[number]), name: "add", status: "completed", text: '{"sum":2}' },
    { ...(open[1] as (typeof open)[number]), name: "add", status: "not-started" },
    { callId: "c4", name: "add", input: {}, status: "failed", text: "No negative numbers." },
  ]);
  expect(note).toContain('- add({"a":1}), call c2: completed. Its result:\n    {"sum":2}');
  expect(note).toContain("call c3: was not started. Call it again if you still need it.");
  expect(note).toContain("call c4: failed: No negative numbers.");
  expect(recoveryNote([])).toContain("No tool call was waiting for a result.");
});

test("an agent names a harness that teve has, or none", async () => {
  const root = copyFixture("claude-project");
  try {
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    expect(registry.get("coder").manifest.harness).toBe("claude-code");

    const file = path.join(root, "agents", "coder", "agent.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace('"claude-code"', '"codex" as never'));
    const [problem] = await new AgentRegistry(root).load();
    expect(problem).toContain('`harness` must be "claude-code" when it is set.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the input of a model call is what the model read anew, read from the cache, and wrote to the cache", () => {
  const started = { input_tokens: 12, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 500, output_tokens: 1 };
  expect(inputTokens(started)).toBe(90_512);
  expect(inputTokens(started, { output_tokens: 40 })).toBe(90_512);
  expect(inputTokens(started, { input_tokens: 20, cache_read_input_tokens: null, output_tokens: 40 })).toBe(90_520);
  expect(inputTokens(undefined, { input_tokens: 7, output_tokens: 40 })).toBe(7);
  expect(inputTokens({ output_tokens: 40 })).toBeUndefined();
  expect(inputTokens(undefined, undefined)).toBeUndefined();
});

test("Claude Code takes the effort of providerOptions.anthropic, and only a level that it knows", () => {
  expect(claudeEffort({ anthropic: { effort: "high" } })).toBe("high");
  expect(claudeEffort({ anthropic: { effort: "max" } })).toBe("max");
  expect(claudeEffort({ anthropic: { effort: "extreme" } })).toBeUndefined();
  expect(claudeEffort({ openai: { effort: "high" } })).toBeUndefined();
  expect(claudeEffort(undefined)).toBeUndefined();
});

test("MAX_MCP_OUTPUT_TOKENS gives Claude Code headroom above MAX_TOOL_RESULT_CHARS", () => {
  const env = claudeEnv({ home: "/turn", configDir: "/turn/config" }, { PATH: "/bin", ANTHROPIC_API_KEY: "key" });
  expect(Number(env.MAX_MCP_OUTPUT_TOKENS)).toBeGreaterThanOrEqual(MAX_TOOL_RESULT_CHARS);
});

test("transient Temporal workflow RPC errors retry with backoff, while permanent errors and aborts stop", async () => {
  expect(isTransientWorkflowRpcError(new Error("Workflow Task in failed state"))).toBe(true);
  expect(isTransientWorkflowRpcError(new Error("consistent query buffer is full"))).toBe(true);
  expect(isTransientWorkflowRpcError(new Error("outer", { cause: Object.assign(new Error("down"), { code: 14 }) }))).toBe(true);
  expect(isTransientWorkflowRpcError(new Error("Workflow execution already completed"))).toBe(false);

  const saved = WORKFLOW_RPC_RETRY.delaysMs;
  WORKFLOW_RPC_RETRY.delaysMs = [1, 1, 1];
  try {
    let attempts = 0;
    const value = await retryWorkflowRpc(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("Workflow Task in failed state");
      return "ok";
    }, new AbortController().signal);
    expect(value).toBe("ok");
    expect(attempts).toBe(3);

    let permanentAttempts = 0;
    await expect(
      retryWorkflowRpc(async () => {
        permanentAttempts += 1;
        throw new Error("Workflow execution not found");
      }, new AbortController().signal)
    ).rejects.toThrow("Workflow execution not found");
    expect(permanentAttempts).toBe(1);

    const abort = new AbortController();
    WORKFLOW_RPC_RETRY.delaysMs = [10_000];
    setTimeout(() => abort.abort(), 15);
    await expect(
      retryWorkflowRpc(async () => {
        throw new Error("consistent query buffer is full");
      }, abort.signal)
    ).rejects.toThrow("The turn was cancelled.");
  } finally {
    WORKFLOW_RPC_RETRY.delaysMs = saved;
  }
});

test("isInFlightUpdateLimitError detects Temporal count and payload size update limit errors", () => {
  expect(isInFlightUpdateLimitError(new Error("limit on number of concurrent in-flight updates has been reached (10)"))).toBe(true);
  expect(isInFlightUpdateLimitError(new Error("limit on total size of in-flight updates has been reached"))).toBe(true);
  expect(isInFlightUpdateLimitError(new Error("wrapped", { cause: new Error("max concurrent in-flight updates exceeded") }))).toBe(true);
  expect(isInFlightUpdateLimitError(new Error("Workflow execution already completed"))).toBe(false);
  expect(isInFlightUpdateLimitError(null)).toBe(false);
});

test("retryWorkflowRpc invokes onRetry with attempt number and delay", async () => {
  const saved = WORKFLOW_RPC_RETRY.delaysMs;
  WORKFLOW_RPC_RETRY.delaysMs = [1, 2];
  const seen: { attempt: number; delayMs: number }[] = [];
  let calls = 0;
  try {
    const out = await retryWorkflowRpc(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("limit on number of concurrent in-flight updates has been reached");
        return "done";
      },
      new AbortController().signal,
      isInFlightUpdateLimitError,
      (_err, attempt, delayMs) => seen.push({ attempt, delayMs })
    );
    expect(out).toBe("done");
    expect(seen).toEqual([
      { attempt: 1, delayMs: 1 },
      { attempt: 2, delayMs: 2 },
    ]);
  } finally {
    WORKFLOW_RPC_RETRY.delaysMs = saved;
  }
});

test("createLimiter transfers permits directly in FIFO order without overshooting on synchronous arrivals", async () => {
  const limit = createLimiter(4);
  let active = 0;
  let peak = 0;
  const order: number[] = [];
  const gates: (() => void)[] = [];

  const start = (id: number) =>
    limit(async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(id);
      try {
        await new Promise<void>((resolve) => {
          gates[id] = resolve;
        });
      } finally {
        active -= 1;
      }
      return id;
    });

  const firstFour = [start(1), start(2), start(3), start(4)];
  const fifth = start(5);
  expect(active).toBe(4);

  gates[1]!();
  const sixth = start(6);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(peak).toBe(4);
  expect(order).toEqual([1, 2, 3, 4, 5]);

  gates[2]!();
  gates[3]!();
  gates[4]!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(order).toEqual([1, 2, 3, 4, 5, 6]);
  gates[5]!();
  gates[6]!();
  expect(await Promise.all([...firstFour, fifth, sixth])).toEqual([1, 2, 3, 4, 5, 6]);
  expect(peak).toBe(4);
  expect(active).toBe(0);

  await expect(limit(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  expect(await limit(async () => "recovered")).toBe("recovered");
});

test("built-in read-only tools set readOnly: true while mutating and control tools leave it unset", () => {
  const sandbox = new Map(SANDBOX_TOOLS);
  expect(sandbox.get("read_file")?.readOnly).toBe(true);
  expect(sandbox.get("bash")?.readOnly).toBeUndefined();
  expect(sandbox.get("write_file")?.readOnly).toBeUndefined();
  expect(sandbox.get("edit_file")?.readOnly).toBeUndefined();

  expect(readFile.readOnly).toBe(true);
  expect(glob.readOnly).toBe(true);
  expect(grep.readOnly).toBe(true);
  expect(webFetch.readOnly).toBe(true);
  expect(readTask.readOnly).toBe(true);

  const catalog = new Map(catalogToolManifests().map((tool) => [tool.name, tool]));
  expect(catalog.get(SEARCH_TOOL_NAME)?.readOnly).toBe(true);
  expect(catalog.get(CALL_TOOL_NAME)?.readOnly).toBeUndefined();
});

function memoryArtifacts() {
  const objects = new Map<string, ToolArtifactObject>();
  const store: ToolArtifactStore = {
    put: async (scope, object) => { objects.set(scope + object.descriptor.handle, object); },
    read: async (scope, handle) => objects.get(scope + handle),
    releaseMedia: async () => undefined,
    lease: async () => undefined,
  };
  return { store, objects };
}

test("a PDF or a file without a store reaches Claude Code as a note", async () => {
  const file = (mediaType: string) =>
    ({ type: "file", data: { type: "reference", reference: { teve: "a".repeat(64) } }, mediaType, filename: "report" }) as const;
  const content = await new ClaudeMedia(undefined).toolContent([{ type: "text", text: "Two files." }, file("application/pdf"), file("image/png")]);
  expect(content).toEqual([
    { type: "text", text: "Two files." },
    { type: "text", text: expect.stringContaining("reads only PNG, JPEG, GIF, and WebP") },
    { type: "text", text: expect.stringContaining("unavailable on this worker") },
  ]);
});

test("an image that cannot be stored leaves a note in the transcript, and the line in memory keeps the image", async () => {
  const sent: ClaudeTranscriptLine[] = [];
  const image = { type: "image", source: { type: "base64", data: "A".repeat(3_000_000), media_type: "image/png" } };
  const media = new ClaudeMedia(undefined);
  const transcript = new WorkflowTranscript({
    loaded: [],
    dehydrate: (line) => media.dehydrate(line),
    send: async (lines) => { sent.push(...lines); },
    onFailure: (error) => { throw error; },
    coalesceMs: 0,
  });
  const line = { type: "user", uuid: "u1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: [image] }] }, toolUseResult: [image] };
  await transcript.append({ projectKey: "p", sessionId: "s" }, [line]);
  await transcript.flush();
  expect(JSON.stringify(sent).length).toBeLessThan(1_000);
  expect(JSON.stringify(sent)).toContain("could not be kept");
  expect(transcript.all()).toEqual([line]);
});

test("a marker for a file of another type does not become an image", async () => {
  const { store } = memoryArtifacts();
  const target = { store, scope: "s", expiresAt: Date.now() + 60_000 };
  const pdf = await storeToolArtifact(store, "s", Buffer.from("%PDF-1.7"), { kind: "media", mediaType: "application/pdf" }, target.expiresAt);
  const line = {
    type: "user", uuid: "u", message: { role: "user", content: [{ type: "text", text: claudeImageMarker(pdf.handle, "image/png") }] },
  };
  const hydrated = await new ClaudeMedia(target).hydrate(line);
  expect(hydrated.message).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("no longer available") }] });
});
