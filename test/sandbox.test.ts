import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as justBash from "just-bash";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { getSandboxState } from "@nautilusengineering/teve/client";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cancelTurn, endSession, getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { createBashSandbox } from "../src/vendor/eve/sandbox/runtime/bindings/just-bash-runtime.js";
import { WORKSPACE_ROOT } from "../src/vendor/eve/sandbox/workspace-types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import type { SandboxEvent } from "./fixtures/sandbox/lib/recording-sandbox.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

const loadRegistry = async () => {
  registry = new AgentRegistry(root);
  registry.log = () => undefined;
  expect(await registry.load()).toEqual([]);
};

const startWorker = async () => {
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
};

const stopWorker = async () => {
  worker.shutdown();
  await running;
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("sandbox");
  await loadRegistry();
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  await startWorker();
});

afterAll(async () => {
  await stopWorker();
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

type ToolOutcome = Extract<SessionOutput, { type: "tool.result" | "tool.error" }>;

const call = async (session: string, tool: string, input: unknown, agent = "coder"): Promise<ToolOutcome> => {
  const text = `call ${tool} ${JSON.stringify(input)}`;
  const outcomes: ToolOutcome[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) {
    if (output.type === "turn.error") throw new Error(output.message);
    if (output.type === "tool.result" || output.type === "tool.error") outcomes.push(output);
  }
  expect(outcomes).toHaveLength(1);
  return outcomes[0] as ToolOutcome;
};

const bash = (session: string, command: string) => call(session, "bash", { command });

const sessionDirs = () => {
  const dir = path.join(root, ".teve", "sandbox-cache", "just-bash", "sessions");
  return existsSync(dir) ? readdirSync(dir).map((name) => path.join(dir, name)) : [];
};

test("an agent with a sandbox file gets the sandbox tools", () => {
  const agent = registry.get("coder");
  expect(agent.sandbox?.providerName).toBe("just-bash");
  expect(agent.manifest.sandbox).toBe(true);
  expect(agent.manifest.tools.map((tool) => tool.name)).toEqual([
    "bash",
    "count_files",
    "edit_file",
    "glob",
    "grep",
    "load_skill",
    "read_file",
    "web_fetch",
    "write_file",
  ]);
});

test("a file in tools/ adds one of eve's other tools, and can change it", () => {
  const coder = registry.get("coder");
  expect(coder.tools.get("glob")?.builtin).toBe(true);
  expect(coder.tools.get("web_fetch")?.builtin).toBe(true);
  expect(coder.tools.get("count_files")?.builtin).toBe(false);

  const fetcher = registry.get("fetcher");
  expect(fetcher.sandbox).toBeUndefined();
  expect(fetcher.manifest.tools).toMatchObject([
    { name: "web_fetch", description: "Fetch a page of the public documentation." },
  ]);
  expect(fetcher.tools.get("web_fetch")?.builtin).toBe(true);
});

test("glob finds files and grep searches their content", async () => {
  await bash(
    "search",
    "mkdir -p src/deep && echo 'const answer = 42;' > src/a.ts && echo 'export const answer = 7;' > src/deep/b.ts && echo nothing > notes.txt"
  );

  const found = await call("search", "glob", { pattern: "**/*.ts" });
  expect(found).toMatchObject({ type: "tool.result" });
  expect((found as { output: string }).output.split("\n").sort()).toEqual([
    "/workspace/src/a.ts",
    "/workspace/src/deep/b.ts",
  ]);

  expect(
    await call("search", "grep", { pattern: "ANSWER", ignoreCase: true, glob: "a.*", outputMode: "content" })
  ).toMatchObject({ type: "tool.result", output: "/workspace/src/a.ts:1:const answer = 42;" });
  expect(await call("search", "grep", { pattern: "not-in-any-file" })).toMatchObject({
    type: "tool.result",
    output: "No matches found",
  });

  const missing = await call("search", "glob", { pattern: "*.ts", path: "no/such/dir" });
  expect(missing).toMatchObject({ type: "tool.error" });
  expect((missing as { message: string }).message).toContain("No such file or directory");
  expect(await call("search", "glob", { pattern: "*", limit: 5000 })).toMatchObject({
    type: "tool.error",
    message: "Invalid input: input.limit must be at most 1000.",
  });
  expect(await bash("search", "cat notes.txt")).toMatchObject({ type: "tool.result", output: "nothing\n" });
});

test("web_fetch refuses a URL that is not public https, with and without a sandbox", async () => {
  const refused = "URL must not target localhost, private, link-local, or reserved IP addresses.";
  expect(await call("fetch", "web_fetch", { url: "http://example.com" })).toMatchObject({
    type: "tool.error",
    message: "URL must start with https://",
  });
  expect(await call("fetch", "web_fetch", { url: "https://127.0.0.1/secret" })).toMatchObject({
    type: "tool.error",
    message: refused,
  });
  expect(await call("fetch", "web_fetch", { url: "https://localhost/" }, "fetcher")).toMatchObject({
    type: "tool.error",
    message: refused,
  });
  expect(await call("fetch", "web_fetch", { url: "https://example.com", format: "pdf" }, "fetcher")).toMatchObject({
    type: "tool.error",
    message: 'Invalid input: input.format must be one of "markdown", "text", "html".',
  });
  expect(await call("fetch", "web_fetch", { url: "https://blocked.example.com/" }, "fetcher")).toMatchObject({
    type: "tool.error",
    message: "web_fetch does not read blocked.example.com.",
  });
});

test("a new sandbox starts with the workspace files and the files of a skill directory", async () => {
  expect(await bash("seed", "cat README.md")).toMatchObject({ type: "tool.result", output: "seeded by the agent\n" });

  const skill = await call("seed", "load_skill", { name: "review" });
  expect(skill).toMatchObject({ type: "tool.result" });
  expect((skill as { output: string }).output).toContain("$HOME/.agents/skills/review/");
  expect(await call("seed", "read_file", { filePath: "$HOME/.agents/skills/review/checklist.md" })).toMatchObject({
    type: "tool.result",
    output: { content: "1: the checklist", totalLines: 1, truncated: false },
  });
  expect(await bash("seed", "cat skills/review/checklist.md")).toMatchObject({
    type: "tool.result",
    output: "the checklist\n",
  });
});

test("a session keeps its sandbox between turns, and across a worker restart", async () => {
  expect(await bash("keep", "echo hi > note.txt")).toMatchObject({ type: "tool.result", output: "(no output)" });
  expect(await call("keep", "read_file", { filePath: "note.txt" })).toMatchObject({
    type: "tool.result",
    output: { content: "1: hi", totalLines: 1, truncated: false },
  });

  await stopWorker();
  await loadRegistry();
  await startWorker();
  expect(await bash("keep", "cat note.txt")).toMatchObject({ type: "tool.result", output: "hi\n" });
});

test("each session has its own sandbox", async () => {
  await bash("one", "echo one > mine.txt");
  expect(await bash("two", "ls")).toMatchObject({ type: "tool.result", output: "README.md\nskills\n" });
});

test("write_file overwrites an existing file and edit_file edits it", async () => {
  await bash("stamps", "echo first > data.txt");

  expect(await call("stamps", "write_file", { filePath: "data.txt", content: "second\n" })).toMatchObject({
    type: "tool.result",
    output: "Overwrote /workspace/data.txt.",
  });
  expect(
    await call("stamps", "edit_file", { path: "data.txt", edits: [{ oldText: "second", newText: "third" }] })
  ).toMatchObject({ type: "tool.result", output: "Successfully replaced 1 block(s) in data.txt." });
  expect(await bash("stamps", "cat data.txt")).toMatchObject({ type: "tool.result", output: "third\n" });
});

test("a command that fails is an error result that ends with its exit code", async () => {
  const failed = await bash("failure", "echo before; exit 3");
  expect(failed).toMatchObject({ type: "tool.error", message: "before\n[exit code: 3]" });
  expect(await bash("failure", "echo after")).toMatchObject({ type: "tool.result", output: "after\n" });
});

test("input that does not match a sandbox tool's schema never reaches the sandbox", async () => {
  const invalid = await call("invalid", "bash", { command: 5 });
  expect(invalid).toMatchObject({ type: "tool.error", message: "Invalid input: input.command must be a string." });
});

test("an agent's own tool reaches the sandbox through ctx.getSandbox()", async () => {
  await bash("own", "touch a b");
  expect(await call("own", "count_files", {})).toMatchObject({ type: "tool.result", output: { files: 4 } });
});

test("ending a session deletes its sandbox, and the next conversation starts with a new one", async () => {
  await endSession(client, { agent: "coder", session: "ended" });
  const before = sessionDirs();
  await bash("ended", "echo old > old.txt");
  const created = sessionDirs().filter((dir) => !before.includes(dir));
  expect(created).toHaveLength(1);

  await endSession(client, { agent: "coder", session: "ended" });
  expect(existsSync(created[0] as string)).toBe(false);
  expect(await bash("ended", "ls")).toMatchObject({ type: "tool.result", output: "README.md\nskills\n" });
});

test("ending a session stops a command that is running and still deletes the sandbox", async () => {
  const before = sessionDirs();
  const text = `call bash ${JSON.stringify({ command: "sleep 100", timeout: 120 })}`;
  const outputs: SessionOutput[] = [];
  const turn = (async () => {
    for await (const output of sendMessage(client, { agent: "coder", session: "busy", text })) outputs.push(output);
  })().catch(() => undefined);
  await expect.poll(() => sessionDirs().filter((dir) => !before.includes(dir)), { timeout: 20_000 }).toHaveLength(1);
  const [dir] = sessionDirs().filter((candidate) => !before.includes(candidate));

  const started = Date.now();
  await endSession(client, { agent: "coder", session: "busy" });
  expect(Date.now() - started).toBeLessThan(25_000);
  await turn;
  expect(outputs.some((output) => output.type === "tool.result")).toBe(false);
  expect(existsSync(dir as string)).toBe(false);
});

test("a cancel stops a command that is running, and the session keeps its sandbox", async () => {
  const before = sessionDirs();
  const text = `call bash ${JSON.stringify({ command: "sleep 100", timeout: 120 })}`;
  const outputs: SessionOutput[] = [];
  const turn = (async () => {
    for await (const output of sendMessage(client, { agent: "coder", session: "stopped", text })) outputs.push(output);
  })();
  const created = () => sessionDirs().filter((dir) => !before.includes(dir));
  await expect.poll(created, { timeout: 20_000 }).toHaveLength(1);

  const started = Date.now();
  expect(await cancelTurn(client, { agent: "coder", session: "stopped" })).toEqual({ status: "accepted" });
  await turn;

  expect(Date.now() - started).toBeLessThan(25_000);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(await bash("stopped", "echo still here")).toMatchObject({ type: "tool.result", output: "still here\n" });
  expect(created()).toHaveLength(1);
  await endSession(client, { agent: "coder", session: "stopped" });
});

test("a session whose sandbox no longer exists gets a new one", async () => {
  const before = sessionDirs();
  await bash("gone", "echo x > lost.txt");
  const [dir] = sessionDirs().filter((candidate) => !before.includes(candidate));
  rmSync(dir as string, { recursive: true, force: true });

  expect(await bash("gone", "ls")).toMatchObject({ type: "tool.result", output: "README.md\nskills\n" });
});

test("refreshTemplate builds the template again, and only new sandboxes start from it", async () => {
  const built = (session: string) => call(session, "bash", { command: "cat built.txt" }, "builder");
  const sandbox = registry.get("builder").sandbox;

  process.env.TEVE_TEST_BUILD = "one";
  expect(await built("first")).toMatchObject({ type: "tool.result", output: "one\n" });

  process.env.TEVE_TEST_BUILD = "two";
  await sandbox?.refreshTemplate("two");
  expect(await built("second")).toMatchObject({ type: "tool.result", output: "two\n" });
  expect(await built("first")).toMatchObject({ type: "tool.result", output: "one\n" });

  process.env.TEVE_TEST_BUILD = "three";
  await sandbox?.refreshTemplate("two");
  expect(await built("third")).toMatchObject({ type: "tool.result", output: "two\n" });
  delete process.env.TEVE_TEST_BUILD;
});

const SANDBOX_EVENTS = Symbol.for("teve.test.sandbox-events");
const globals = globalThis as typeof globalThis & { [SANDBOX_EVENTS]?: SandboxEvent[] };
const sandboxEvents: SandboxEvent[] = (globals[SANDBOX_EVENTS] ??= []);

const lifecycle = (agent: string, session: string) =>
  sandboxEvents.filter((entry) => entry.session.startsWith(`teve:${agent}:${session}:`)).map((entry) => entry.event);

test("the sandbox query returns null before the session first opens a sandbox", async () => {
  const ref = { agent: "idler", session: "unused" };
  for await (const output of sendMessage(client, { ...ref, text: "say hi" })) {
    if (output.type === "turn.error") throw new Error(output.message);
  }

  expect(await getSandboxState(client, ref)).toBeNull();
  expect(lifecycle(ref.agent, ref.session)).toEqual([]);
});

describe("sandbox idle and session expiry", () => {
  let clock: TestWorkflowEnvironment;
  let clockWorker: Worker;
  let clockRunning: Promise<void>;

  beforeAll(async () => {
    clock = await TestWorkflowEnvironment.createTimeSkipping();
    clockWorker = await createTeveWorker({ root, registry, connection: clock.nativeConnection, provider: mock.provider });
    clockRunning = clockWorker.run();
  });

  afterAll(async () => {
    clockWorker?.shutdown();
    await clockRunning;
    await clock?.teardown();
  });

  const callOnClock = async (session: string, tool: string, input: unknown, agent: string): Promise<ToolOutcome> => {
    const text = `call ${tool} ${JSON.stringify(input)}`;
    const outcomes: ToolOutcome[] = [];
    for await (const output of sendMessage(clock.client, { agent, session, text })) {
      if (output.type === "turn.error") throw new Error(output.message);
      if (output.type === "tool.result" || output.type === "tool.error") outcomes.push(output);
    }
    expect(outcomes).toHaveLength(1);
    return outcomes[0] as ToolOutcome;
  };

  test("a sandbox stops once its session has been idle for idleTimeoutMs, and the next turn resumes it", async () => {
    expect(registry.get("idler").sandbox?.idleTimeoutMs(null)).toBe(3_000);
    expect(registry.get("coder").sandbox?.idleTimeoutMs(null)).toBeUndefined();

    await callOnClock("window", "note", { text: "kept" }, "idler");
    expect(await callOnClock("window", "note", {}, "idler")).toMatchObject({ type: "tool.result", output: { note: "kept" } });
    expect(lifecycle("idler", "window")).toEqual(["start", "resume"]);

    const ref = { agent: "idler", session: "window" };
    const workflowId = sessionWorkflowId(ref);
    const handle = clock.client.workflow.getHandle(workflowId);
    const sessionId = `${workflowId}:${(await handle.describe()).runId}`;
    const recorded = {
      sessionId,
      providerName: "recording",
      generation: expect.any(String),
      stateProtocolVersion: 1,
      state: { dir: path.join(root, ".teve", "sandbox-cache", "recording", sessionId.replace(/[^\w-]/g, "_")) },
    };
    expect(await getSandboxState(clock.client, ref)).toEqual({ ...recorded, running: { idleTimeoutMs: 3_000 } });

    await clock.sleep(2_000);
    expect(lifecycle("idler", "window")).toEqual(["start", "resume"]);

    await clock.sleep(1_500);
    await expect.poll(() => lifecycle("idler", "window"), { timeout: 10_000 }).toEqual(["start", "resume", "idle"]);

    await expect.poll(() => getSandboxState(clock.client, ref)).toEqual(recorded);
    const messages = await getMessages(clock.client, ref);
    const history = await handle.fetchHistory();
    const stopped = await getSandboxState(clock.client, ref);
    expect(stopped).toEqual(recorded);
    expect(await getSandboxState(clock.client, ref)).toEqual(stopped);
    expect(await getMessages(clock.client, ref)).toEqual(messages);
    expect(await handle.fetchHistory()).toEqual(history);
    expect(lifecycle("idler", "window")).toEqual(["start", "resume", "idle"]);

    expect(await callOnClock("window", "note", {}, "idler")).toMatchObject({ type: "tool.result", output: { note: "kept" } });
    await clock.sleep(3_500);
    await expect
      .poll(() => lifecycle("idler", "window"), { timeout: 10_000 })
      .toEqual(["start", "resume", "idle", "resume", "idle"]);

    await endSession(clock.client, ref);
    expect(lifecycle("idler", "window").at(-1)).toBe("end");
  });

  test("with idleTimeoutMs 0 the sandbox stops when the turn ends, and the session still ends on time", async () => {
    await callOnClock("zero", "note", { text: "x" }, "eager");
    await expect.poll(() => lifecycle("eager", "zero"), { timeout: 10_000 }).toEqual(["start", "idle"]);

    await clock.sleep(3_000);
    expect(lifecycle("eager", "zero")).toEqual(["start", "idle"]);

    await clock.sleep(1_500);
    await expect.poll(() => lifecycle("eager", "zero"), { timeout: 10_000 }).toEqual(["start", "idle", "end"]);
  });

  test("a sandbox that a tool stopped gets no idle stop", async () => {
    expect(await callOnClock("stopped", "stop_sandbox", {}, "eager")).toMatchObject({ type: "tool.result" });
    await clock.sleep(4_500);
    await expect.poll(() => lifecycle("eager", "stopped"), { timeout: 10_000 }).toEqual(["start", "stop", "end"]);
  });
});

test("an agent with sandbox.ts beside a sandbox directory fails to load", async () => {
  const broken = copyFixture("sandbox");
  try {
    const agent = path.join(broken, "agents", "coder", "agent");
    writeFileSync(path.join(agent, "sandbox.ts"), "export default 1;\n");
    expect(await new AgentRegistry(broken).load()).toEqual([
      "coder: agents/coder/agent/sandbox.ts and agents/coder/agent/sandbox/ both exist. Move the file to agents/coder/agent/sandbox/sandbox.ts.",
    ]);
  } finally {
    rmSync(broken, { recursive: true, force: true });
  }
});

test("a sandbox directory without a sandbox file uses the default sandbox", async () => {
  const plain = copyFixture("sandbox");
  try {
    const agent = path.join(plain, "agents", "coder", "agent");
    rmSync(path.join(agent, "sandbox", "sandbox.ts"));
    mkdirSync(path.join(agent, "sandbox"), { recursive: true });
    const loaded = new AgentRegistry(plain);
    expect(await loaded.load()).toEqual([]);
    expect(loaded.get("coder").sandbox?.providerName).toBe("default");
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});

test("parallel bash commands and writes settle on JustBashSandbox", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "teve-just-bash-parallel-"));
  const options = { rootPath: dir, storagePath: dir, justBash, resolveProjectPath: (p: string) => p };
  const first = await createBashSandbox(options);
  const second = await createBashSandbox(options);
  try {
    const run = async (sandbox: typeof first, command: string) =>
      (await sandbox.spawn({ command, env: {}, workingDirectory: WORKSPACE_ROOT })).wait();
    await Promise.all([
      run(first, "echo one > one.txt"),
      run(first, "rm missing.txt"),
      run(second, "echo two > two.txt"),
      first.writeFiles({ files: [{ path: `${WORKSPACE_ROOT}/api.txt`, content: Buffer.from("api\n") }] }),
    ]);
    for (const name of ["one", "two", "api"]) {
      const content = await first.readFile({ path: `${WORKSPACE_ROOT}/${name}.txt` });
      expect(new TextDecoder().decode(content as Uint8Array)).toBe(`${name}\n`);
    }
  } finally {
    await first.stop();
    await second.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
