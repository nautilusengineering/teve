import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { Client } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createChannelHandler } from "../src/channels/host.js";
import { sessionOperations } from "../src/channels/session.js";
import { serveChannels } from "../src/channels/server.js";
import {
  answerQuestion,
  cancelTurn,
  clearSession,
  endSession,
  getMessages,
  type SessionOutput,
  sendMessage,
  sessionWorkflowId,
} from "../src/client.js";
import { HANDOFF_REQUEST } from "../src/compaction.js";
import { temporalCliPath } from "../src/connect.js";
import {
  CLAUDE_SESSION_QUERY,
  CLAUDE_TOOL_UPDATE,
  CLAUDE_TRANSCRIPT_LIMIT_BYTES,
  CLAUDE_TRANSCRIPT_SIGNAL,
  type ClaudeSessionPage,
  DEFAULT_TASK_QUEUE,
  EVENTS_QUERY,
  type EventsPage,
  MAX_TOOL_RESULT_CHARS,
  OPEN_QUESTION_QUERY,
} from "../src/types.js";
import { Client as EveClient } from "../src/vendor/eve/client/index.js";
import type { SessionStreamEvent } from "../src/vendor/eve/protocol/session-event.js";
import {
  CLAUDE_TOOL_CONCURRENCY,
  MAX_TURNS_WRAP_UP_PROMPT,
  QUEUED_TURN,
} from "../src/claude-code/turn.js";
import { workflowBundlerOptions } from "../src/model-activity.js";
import type { ToolArtifactStore } from "../src/tool-artifacts.js";
import { claudeImageHandles } from "../src/tool-media-ref.js";
import { AgentRegistry, createTeveWorker, localToolArtifactStore } from "../src/worker.js";
import type { ClaudeCredentialRequest, ClaudeLimitReport } from "../src/worker.js";
import { createScriptedClaudeSdk, HANG, LIMIT_REACHED, LIMITED_TOKEN, REFUSED } from "./claude-sdk.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const scripted = createScriptedClaudeSdk();
let root: string;
let registry: AgentRegistry;
const nativeMock = createMockProvider();
const MOVER_ON_CLAUDE_CODE = 'export default { model: "anthropic/claude-test-5.5", harness: "claude-code" };';
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let server: Server;
let eve: EveClient;
let broken = false;
const artifactDirectory = mkdtempSync(path.join(tmpdir(), "teve-claude-artifacts-"));
const localArtifacts = localToolArtifactStore(artifactDirectory);
const released: string[] = [];
let artifactsLost = false;
const artifacts: ToolArtifactStore = {
  put: (...args) => localArtifacts.put(...args),
  read: async (...args) => artifactsLost ? undefined : await localArtifacts.read(...args),
  lease: (...args) => localArtifacts.lease(...args),
  releaseMedia: async (scope, handles, signal) => {
    released.push(...handles);
    await localArtifacts.releaseMedia(scope, handles, signal);
  },
};
const picks: ClaudeCredentialRequest[] = [];
const reports: ClaudeLimitReport[] = [];
const before = { key: process.env.ANTHROPIC_API_KEY, token: process.env.CLAUDE_CODE_OAUTH_TOKEN };

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.TEVE_DEV = "1";
  root = copyFixture("claude-project");
  mkdirSync(path.join(root, "agents", "mover"), { recursive: true });
  writeFileSync(path.join(root, "agents", "mover", "agent.ts"), MOVER_ON_CLAUDE_CODE);
  writeFileSync(path.join(root, "agents", "mover", "instructions.md"), "You move between loops.");
  mkdirSync(path.join(root, "agents", "coder-budget"), { recursive: true });
  writeFileSync(path.join(root, "agents", "coder-budget", "agent.ts"),
    'export default { model: "anthropic/claude-test-5.5", harness: "claude-code", limits: { sessionUsage: ({ window }) => window.inputTokens - window.cacheReadTokens >= 5 } };');
  writeFileSync(path.join(root, "agents", "coder-budget", "instructions.md"), "Measure the uncached token usage.");
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=60"],
    },
  });
  client = environment.client;
  worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    models: (id) => (id === "native-mock" ? nativeMock.provider.languageModel("mock") : undefined),
    toolArtifacts: { project: "claude-code", store: artifacts },
    claudeSdk: async () => {
      if (broken) throw ApplicationFailure.nonRetryable("The Agent SDK is gone.");
      return scripted.sdk;
    },
    claudeCredentials: {
      pick: async (request) => {
        if (!request.sessionId.startsWith("teve:coder:plan-")) return undefined;
        picks.push(request);
        if (request.sessionId === "teve:coder:plan-limited" && request.attempt === 1) {
          return { id: "limited", token: LIMITED_TOKEN };
        }
        return { id: "second", token: "sk-ant-oat01-second" };
      },
      report: (report) => {
        reports.push(report);
      },
    },
  });
  running = worker.run();
  server = await serveChannels(createChannelHandler({ registry, client, devAgent: "coder" }), 0, "127.0.0.1");
  eve = new EveClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});

afterAll(async () => {
  delete process.env.TEVE_DEV;
  server.close();
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
  rmSync(artifactDirectory, { recursive: true, force: true });
  if (before.key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = before.key;
  if (before.token !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = before.token;
});

const ADD = 'add {"a":2,"b":3}';
const textOf = (outputs: SessionOutput[]) =>
  outputs.flatMap((output) => (output.type === "text.delta" ? [output.text] : [])).join("");
const events = (outputs: SessionOutput[]) => outputs.filter((output) => output.type !== "text.delta");
const queriesFor = (first: string) => scripted.queries.filter((query) => query.first === first);

async function turn(
  session: string,
  text: string,
  onOutput?: (output: SessionOutput) => Promise<unknown> | undefined,
  agent = "coder"
) {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) {
    outputs.push(output);
    await onOutput?.(output);
  }
  return outputs;
}

async function transcriptOf(session: string, agent = "coder") {
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent, session }));
  const batches: ClaudeSessionPage["batches"] = [];
  for (let from = 0; ; ) {
    const page = await handle.query<ClaudeSessionPage, [number]>(CLAUDE_SESSION_QUERY, from);
    batches.push(...page.batches);
    if (page.next >= page.end) return batches;
    from = page.next;
  }
}

const SUMMARIZED = ["message.user", "context.started", "context.settled", "turn.end"];
const types = (outputs: SessionOutput[]) => events(outputs).map((output) => output.type);

test("a turn runs in Claude Code, with the agent's instructions and tools and none of Claude Code's own", async () => {
  const outputs = await turn("plain", "hello there");

  expect(textOf(outputs)).toBe("You said: hello there");
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "You said: hello there" });
  expect(await getMessages(client, { agent: "coder", session: "plain" })).toEqual([
    { role: "user", content: "hello there" },
    { role: "assistant", content: "You said: hello there" },
  ]);

  const [query] = queriesFor("hello there");
  const { options } = query as NonNullable<typeof query>;
  expect(options.model).toBe("claude-test-5-5");
  expect(options.maxTurns).toBe(7);
  expect(options.effort).toBeUndefined();
  expect(options.tools).toEqual([]);
  expect(options.allowedTools).toEqual(
    ["abortable", "add", "ask_question", "labels", "long", "no_reply", "projected", "sleep"].map((name) => `mcp__teve__${name}`)
  );
  expect(Object.keys(query?.tools ?? {})).toEqual(["abortable", "add", "ask_question", "labels", "long", "no_reply", "projected", "sleep"]);
  expect(query?.tools.add).toMatchObject({ type: "object", required: ["a", "b"] });
  expect(options.settingSources).toEqual([]);
  expect(options.permissionMode).toBe("dontAsk");
  expect(options.systemPrompt.preset).toBe("claude_code");
  expect(options.systemPrompt.append).toContain("You are the coder of the test suite.");
  expect(options.systemPrompt.append).toContain("Your only tools are this agent's");
  expect(options.env.ANTHROPIC_API_KEY).toBe("test-key");
  expect(Object.keys(options.env).filter((name) => name.startsWith("TEMPORAL") || name.startsWith("VITEST"))).toEqual([]);
  expect(options.env.HOME).toBe(options.cwd);
});

test("the worker chooses the credential of a turn and hears the plan's limits", async () => {
  expect(events(await turn("plan-one", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });

  const query = scripted.queries.at(-1);
  expect(query?.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat01-second");
  expect(query?.options.env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(picks.at(-1)).toEqual({
    agent: "coder",
    sessionId: "teve:coder:plan-one",
    turnId: expect.any(String),
    model: "anthropic/claude-test-5.5",
    attempt: 1,
  });
  await expect.poll(() => reports.find((report) => report.sessionId === "teve:coder:plan-one")).toEqual({
    credentialId: "second",
    agent: "coder",
    sessionId: "teve:coder:plan-one",
    model: "anthropic/claude-test-5.5",
    status: "allowed",
    windows: {
      five_hour: { utilization: 0.25, resetsAt: 1_795_300_000_000, status: "allowed" },
      seven_day: { utilization: 0.4, resetsAt: 1_795_900_000_000, status: "allowed" },
    },
  });
});

test("a turn whose plan is at its limit continues on the credential that the worker chooses next", async () => {
  const outputs = events(await turn("plan-limited", "hello"));

  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringMatching(/^Recovered: \[Recovery\]/) });
  expect(outputs.map((output) => output.type)).toEqual(["message.user", "turn.end"]);
  const tokens = scripted.queries.slice(-2).map((query) => query.options.env.CLAUDE_CODE_OAUTH_TOKEN);
  expect(tokens).toEqual([LIMITED_TOKEN, "sk-ant-oat01-second"]);
  expect(picks.filter((pick) => pick.sessionId === "teve:coder:plan-limited").map((pick) => pick.attempt)).toEqual([1, 2]);
  expect(reports.find((report) => report.credentialId === "limited")).toMatchObject({
    status: "rejected",
    windows: { five_hour: { utilization: 1, status: "rejected" } },
  });
  expect(scripted.queries.at(-1)?.options.resume).toBe(scripted.queries.at(-2)?.options.sessionId);
  expect(LIMIT_REACHED).toContain("limit");
});

test("Claude Code reads projected text and errors while the stream carries the client result", async () => {
  for (const error of [false, true]) {
    const outputs = await turn("projected", `call projected ${JSON.stringify({ error })}`);
    expect(outputs).toContainEqual(expect.objectContaining({
      type: "tool.result",
      tool: "projected",
      output: { raw: "client-only", error, callId: expect.any(String) },
    }));
    expect(outputs.at(-1)).toEqual({
      type: "turn.end",
      text: error ? "Tool failed: This is a model error." : "Tool said: This is projected text.",
    });
  }
});

const PNG = "iVBORw0KGgo";
const MEDIA = 'call projected {"error":false,"mode":"media"}';
const imagesIn = (lines: unknown) => JSON.stringify(lines).split(PNG).length - 1;

test("Claude Code reads a tool's image, and the session keeps only a reference to it", async () => {
  const ref = { agent: "coder", session: "media" };
  const media = await turn(ref.session, MEDIA);
  expect(media.at(-1)).toEqual({ type: "turn.end", text: "Tool said: <image/png>" });
  const kept = await transcriptOf(ref.session);
  const handles = claudeImageHandles(kept);
  expect(handles).toHaveLength(1);
  for (const batch of kept) {
    expect(batch.bytes).toBe(batch.lines.reduce((sum, line) => sum + Buffer.byteLength(JSON.stringify(line)), 0));
  }
  const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  const payloads: string[] = [];
  const collect = (value: unknown): void => {
    if (value instanceof Uint8Array) payloads.push(Buffer.from(value).toString());
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(collect);
  };
  collect(history.events);
  expect(payloads.join()).toContain("<image/png>");
  for (const held of [media, kept, await getMessages(client, ref), payloads]) expect(imagesIn(held)).toBe(0);

  await turn(ref.session, "look again");
  expect(imagesIn(scripted.queries.at(-1)?.resumed)).toBe(2);

  artifactsLost = true;
  await turn(ref.session, "look once more").finally(() => { artifactsLost = false; });
  expect(imagesIn(scripted.queries.at(-1)?.resumed)).toBe(0);
  expect(JSON.stringify(scripted.queries.at(-1)?.resumed)).toContain("no longer available");
  expect(claudeImageHandles(await transcriptOf(ref.session))).toEqual(handles);

  expect(released).not.toContain(handles[0]);
  await clearSession(client, ref);
  await expect.poll(() => released).toContain(handles[0]);
});

test("a summary frees the images of the conversation that it replaces", async () => {
  await turn("media-summary", MEDIA);
  const [handle] = claudeImageHandles(await transcriptOf("media-summary"));
  expect(handle).toBeDefined();
  expect(events(await turn("media-summary", "write 5"))[2]).toMatchObject({ outcome: "completed", stage: "summary-only" });
  await expect.poll(() => released).toContain(handle);
  expect(claudeImageHandles(await transcriptOf("media-summary"))).toEqual([]);
});

test("a turn that resumes after a crash says that Claude Code has not seen the image, and frees it", async () => {
  const already = released.length;
  const outputs = await turn("media-crash", MEDIA.replace("call", "crash"));
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("did not reach you. To see it, call the tool again.") });
  const [result] = outputs.filter((output) => output.type === "tool.result");
  expect(result?.output).toMatchObject({ attachments: [{ handle: expect.any(String) }] });
  expect([...new Set(released.slice(already))]).toEqual([(result?.output as { attachments: { handle: string }[] }).attachments[0]!.handle]);
});

test("Claude Code gets text for an image that the worker cannot load", async () => {
  artifactsLost = true;
  const outputs = await turn("media-lost", MEDIA).finally(() => { artifactsLost = false; });
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("unavailable on this worker") });
});

test("Claude Code refuses interactive auth from a tool", async () => {
  const ref = { agent: "coder", session: "media-and-auth" };
  const auth = await turn(ref.session, 'call projected {"error":false,"mode":"auth"}');
  expect(auth.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Claude Code harness cannot start interactive tool sign-in") });
  expect(auth.some((event) => event.type === "signin.asked")).toBe(false);
});

test("the session runs a tool call of the model as an activity, and the next turn resumes the conversation", async () => {
  const outputs = events(await turn("tools", `call ${ADD}`));

  expect(outputs).toEqual([
    { type: "message.user", text: `call ${ADD}`, id: expect.any(String) },
    { type: "tool.call", callId: expect.stringMatching(/^toolu_/), tool: "add", input: { a: 2, b: 3 } },
    { type: "tool.result", callId: expect.stringMatching(/^toolu_/), tool: "add", output: { sum: 5, turn: 0 } },
    { type: "turn.end", text: 'Tool said: {"sum":5,"turn":0}' },
  ]);

  const failed = events(await turn("tools", 'call add {"a":-1,"b":3}'));
  expect(failed.at(-2)).toMatchObject({ type: "tool.error", tool: "add", message: "No negative numbers." });
  expect(failed.at(-1)).toEqual({ type: "turn.end", text: "Tool failed: No negative numbers." });

  const conversation = await getMessages(client, { agent: "coder", session: "tools" });
  expect(conversation.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "tool",
    "assistant",
    "user",
    "assistant",
    "tool",
    "assistant",
  ]);
  expect(conversation[1]).toEqual({
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: expect.stringMatching(/^toolu_/), toolName: "add", input: { a: 2, b: 3 } }],
  });
  expect(conversation[6]).toMatchObject({
    role: "tool",
    content: [{ type: "tool-result", toolName: "add", output: { type: "error-text", value: "No negative numbers." } }],
  });

  expect((await turn("tools", "count")).at(-1)).toEqual({ type: "turn.end", text: "2 earlier messages" });
  const [first] = queriesFor(`call ${ADD}`);
  const [third] = queriesFor("count");
  expect(first?.options.sessionId).toEqual(expect.any(String));
  expect(first?.options.resume).toBeUndefined();
  expect(third?.options.resume).toBe(first?.options.sessionId);
  expect(third?.prior).toBeGreaterThan(0);
});

test("a clear drops Claude Code's transcript, and the next turn starts a new conversation there", async () => {
  const ref = { agent: "coder", session: "cleared" };
  await turn("cleared", "clear one");
  await turn("cleared", "clear two");
  const [first] = queriesFor("clear one");
  const [second] = queriesFor("clear two");
  expect(second?.options.resume).toBe(first?.options.sessionId);
  expect(second?.prior).toBeGreaterThan(0);
  expect((await transcriptOf("cleared")).length).toBeGreaterThan(0);

  await clearSession(client, ref);

  expect(await transcriptOf("cleared")).toEqual([]);
  expect(await getMessages(client, ref)).toEqual([]);
  expect(events(await turn("cleared", "clear three")).at(-1)).toEqual({ type: "turn.end", text: "You said: clear three" });
  const [third] = queriesFor("clear three");
  expect(third?.options.resume).toBeUndefined();
  expect(third?.options.sessionId).not.toBe(first?.options.sessionId);
  expect(third?.prior).toBe(0);
  expect(await getMessages(client, ref)).toEqual([
    { role: "user", content: "clear three" },
    { role: "assistant", content: "You said: clear three" },
  ]);
});

test("Session.reply reaches the next Claude Code prompt once without starting the SDK", async () => {
  const ref = { agent: "coder", session: "literal" };
  await turn(ref.session, "hello support");
  const before = scripted.queries.length;
  const sessions = sessionOperations({ client, agent: ref.agent, channel: "eve", taskQueue: DEFAULT_TASK_QUEUE });
  const text = "Support confirmed your refund.";
  await sessions.attachSession(ref.session).reply(text);
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "turn.end" && event.text === text);
  expect(scripted.queries).toHaveLength(before);
  expect((await getMessages(client, ref)).at(-1)).toEqual({ role: "assistant", content: text });
  await turn(ref.session, "thanks");
  expect(scripted.queries.at(-1)?.first).toContain(`Earlier in the conversation, the assistant said:\n${text}`);
  await turn(ref.session, "next");
  expect(scripted.queries.at(-1)?.first).toBe("next");
});

test("the model reads an image or a PDF of a message from its web address, and any other file is a note", async () => {
  const files = [
    { url: "https://files.example.com/wash.png", mediaType: "image/png", filename: "wash.png" },
    { url: "https://files.example.com/prices.pdf", mediaType: "application/pdf" },
    { url: "https://files.example.com/notes.txt", mediaType: "text/plain", filename: "notes.txt" },
    { url: "teve-file:?p=abc", mediaType: "image/png", filename: "from-a-channel.png" },
  ];
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "coder", session: "files", text: "look at these", files })) {
    outputs.push(output);
  }
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end" });

  expect(scripted.queries.at(-1)?.content).toEqual([
    { type: "text", text: "look at these" },
    { type: "image", source: { type: "url", url: "https://files.example.com/wash.png" } },
    { type: "document", source: { type: "url", url: "https://files.example.com/prices.pdf" } },
    { type: "text", text: expect.stringContaining("The file notes.txt (text/plain) did not reach you") },
    { type: "text", text: expect.stringContaining("The file from-a-channel.png (image/png) did not reach you") },
  ]);
  await turn("files", "and this");
  expect(scripted.queries.at(-1)?.content).toBe("and this");
});

test("a tool whose input is an object with any keys gets every key", async () => {
  const text = 'call labels {"priority":"high","team":"billing"}';
  const outputs = events(await turn("labels", text));

  expect(outputs[2]).toEqual({
    type: "tool.result",
    callId: expect.any(String),
    tool: "labels",
    output: { priority: "high", team: "billing" },
  });
  expect(queriesFor(text)[0]?.tools.labels).toMatchObject({ type: "object", additionalProperties: { type: "string" } });
});

test("the browser chat reads a Claude Code turn as it reads a turn of teve's own loop", async () => {
  const { delivery } = await eve.sessions.create({ message: `call ${ADD}` });
  const lines: SessionStreamEvent[] = [];
  for await (const line of delivery.stream()) lines.push(line);

  expect(lines.map((line) => line.type).filter((type) => type !== "content.delta")).toEqual([
    "delivery.admitted",
    "turn.started",
    "delivery.consumed",
    "call.requested",
    "call.started",
    "call.settled",
    "model.requested",
    "model.started",
    "model.settled",
    "usage.recorded",
    "model.requested",
    "model.started",
    "model.settled",
    "usage.recorded",
    "content.completed",
    "turn.settled",
    "delivery.settled",
  ]);
  const streamed = lines.flatMap((line) => (line.type === "content.delta" ? [line.data.delta] : [])).join("");
  expect(streamed).toBe('Tool said: {"sum":5,"turn":0}');
});

test("the session cuts a tool result that is too long for the model, keeping both head and tail", async () => {
  const chars = MAX_TOOL_RESULT_CHARS + 100;
  const outputs = events(await turn("long", `call long {"chars":${chars}}`));
  const end = outputs.at(-1) as { type: "turn.end"; text: string };

  expect(end.text.length).toBeLessThan(chars);
  expect(end.text).toContain("HEAD");
  expect(end.text).toContain("TAIL");
  expect(end.text).toContain("[teve cut 100 characters from the middle of this result.]");
});

test("a turn that resumes after Claude Code stopped tells the model how the call ended, and the tool runs once", async () => {
  const outputs = events(await turn("crash", `crash ${ADD}`));

  expect(outputs.filter((output) => output.type === "tool.call")).toHaveLength(1);
  const end = outputs.at(-1) as { type: "turn.end"; text: string };
  expect(end.type).toBe("turn.end");
  expect(end.text).toMatch(/^Recovered: \[Recovery\] Your previous turn was interrupted/);
  expect(end.text).toMatch(/- add\(\{"a":2,"b":3\}\), call toolu_\S+: completed\. Its result:\n\s+\{"sum":5,"turn":0\}/);

  const resumed = scripted.queries.filter((query) => query.first.includes("[Recovery]")).at(-1);
  expect(resumed?.options.resume).toBe(queriesFor(`crash ${ADD}`)[0]?.options.sessionId);
});

test("a turn with more than a megabyte of transcript resumes after Claude Code stopped", async () => {
  const outputs = events(await turn("heavy", `write 5 then crash ${ADD}`));

  expect(outputs.filter((output) => output.type === "tool.call")).toHaveLength(1);
  const end = outputs.at(-1) as { type: "turn.end"; text: string };
  expect(end.type).toBe("turn.end");
  expect(end.text).toMatch(/^Recovered: \[Recovery\]/);
  expect(end.text).toMatch(/call toolu_\S+: completed\. Its result:\n\s+\{"sum":5/);
  expect(scripted.queries.at(-2)?.prior).toBe(7);
  expect(outputs.at(-2)).toMatchObject({ type: "context.settled", outcome: "completed" });
});

test("a turn makes its tool calls one after another, and each has a result of its own", async () => {
  const outputs = events(await turn("several", `repeat 3 call ${ADD}`));

  expect(outputs.map((output) => output.type)).toEqual([
    "message.user",
    "tool.call",
    "tool.result",
    "tool.call",
    "tool.result",
    "tool.call",
    "tool.result",
    "turn.end",
  ]);
  const ids = outputs.flatMap((output) => (output.type === "tool.call" ? [output.callId] : []));
  expect(new Set(ids).size).toBe(3);
});

test("a turn that resumes does not run a call that the session never heard of", async () => {
  const outputs = events(await turn("crash-before", `crash-before ${ADD}`));

  expect(outputs.filter((output) => output.type === "tool.call")).toHaveLength(0);
  const end = outputs.at(-1) as { type: "turn.end"; text: string };
  expect(end.text).toMatch(/call toolu_\S+: was not started\. Call it again if you still need it\./);
});

test("a turn whose answer Claude Code had written returns that answer, and the model does not answer twice", async () => {
  const queries = scripted.queries.length;
  const outputs = events(await turn("answered", "crash-after-answer once"));

  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "You said: once" });
  expect(scripted.queries.length).toBe(queries + 1);
});

test("a call of no_reply ends the turn with no answer", async () => {
  const outputs = await turn("quiet", "call no_reply {}");

  expect(textOf(outputs)).toBe("");
  expect(events(outputs).map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "turn.end"]);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });
  expect((await getMessages(client, { agent: "coder", session: "quiet" })).map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "tool",
  ]);
});

test("the answer of a turn in Claude Code goes to the session that replyTo names, and a call of no_reply sends nothing", async () => {
  const main = { agent: "coder", session: "reply-main" };
  const run = { agent: "coder", session: "reply-run" };
  const send = async (text: string) => {
    const outputs: SessionOutput[] = [];
    for await (const output of sendMessage(client, { ...run, text, replyTo: main })) outputs.push(output);
    return outputs.at(-1);
  };

  expect(await send("call no_reply {}")).toEqual({ type: "turn.end", text: "" });
  expect(await send("the build is red")).toEqual({ type: "turn.end", text: "You said: the build is red" });

  const texts = async () =>
    (await getMessages(client, main).catch(() => [])).map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    );
  await expect
    .poll(texts, { timeout: 15_000 })
    .toEqual(["You said: the build is red", "You said: You said: the build is red"]);
});

async function takenIn(session: string) {
  const lines = (await transcriptOf(session)).flatMap((batch) => batch.lines);
  return lines.flatMap((line) => {
    const attachment = line.attachment as { type?: string; prompt?: string } | undefined;
    return attachment?.type === "queued_command" ? [attachment.prompt] : [];
  });
}

const WOKEN = "Tool said: Stopped early because a new message arrived.";

test("a message that arrives during a turn ends a sleep, and the model reads it with the result", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer", 'call sleep {"seconds":600}', (output) => {
      if (output.type === "tool.call") second = turn("steer", "and say hello");
      return undefined;
    })
  );

  const answer = `${WOKEN} Then you said: and say hello`;
  expect(first).toEqual([
    { type: "message.user", text: 'call sleep {"seconds":600}', id: expect.any(String) },
    expect.objectContaining({ type: "tool.call", tool: "sleep" }),
    expect.objectContaining({ type: "tool.result", tool: "sleep" }),
    { type: "message.user", text: "and say hello", id: expect.any(String) },
    { type: "turn.end", text: answer },
  ]);
  expect(events(await (second as Promise<SessionOutput[]>))).toEqual([
    { type: "message.user", text: "and say hello", id: expect.any(String) },
    { type: "turn.end", text: answer },
  ]);

  expect(queriesFor("and say hello")).toHaveLength(0);
  expect(await takenIn("steer")).toEqual(["and say hello"]);
  const conversation = await getMessages(client, { agent: "coder", session: "steer" });
  expect(conversation.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
  expect(conversation[3]).toEqual({ role: "user", content: "and say hello" });
  expect(conversation[4]).toEqual({ role: "assistant", content: answer });
});

async function hangingTurn(session: string, turnPolicy?: "queue") {
  const ref = { agent: "coder", session };
  const outputs: SessionOutput[] = [];
  let cancelled = false;
  for await (const output of sendMessage(client, { ...ref, text: HANG, ...(turnPolicy !== undefined && { turnPolicy }) })) {
    outputs.push(output);
    if (output.type !== "text.delta" || cancelled) continue;
    cancelled = true;
    await cancelTurn(client, ref);
  }
  return outputs;
}

async function startedIn(session: string) {
  const lines = (await transcriptOf(session)).flatMap((batch) => batch.lines);
  return lines.flatMap((line) => {
    const content = line.type === "user" ? (line.message as { content?: unknown }).content : undefined;
    return typeof content === "string" ? [content] : [];
  });
}

test("a message with the turn policy `queue` ends a sleep and starts the next turn", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer-queue", 'call sleep {"seconds":601}', (output) => {
      if (output.type === "tool.call") second = hangingTurn("steer-queue", "queue");
      return undefined;
    })
  );

  expect(first.map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "turn.end"]);
  expect(first.at(-1)).toEqual({ type: "turn.end", text: WOKEN });
  expect(types(await (second as Promise<SessionOutput[]>))).toEqual(["message.user", "turn.cancelled"]);
  expect(await takenIn("steer-queue")).toEqual([]);
  expect(await startedIn("steer-queue")).toEqual(['call sleep {"seconds":601}', HANG]);
});

test("a message that Claude Code does not take into the turn gets its answer from the same Claude Code", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const outputs = await turn("steer-late", 'late call sleep {"seconds":602}', (output) => {
    if (output.type === "tool.call") second = turn("steer-late", "what else");
    return undefined;
  });

  expect(types(outputs)).toEqual(["message.user", "tool.call", "tool.result", "message.user", "turn.end"]);
  expect(events(outputs).at(-1)).toEqual({ type: "turn.end", text: "You said: what else" });
  expect(textOf(outputs)).toBe(`${WOKEN}You said: what else`);
  expect(events(await (second as Promise<SessionOutput[]>)).at(-1)).toEqual({ type: "turn.end", text: "You said: what else" });

  expect(queriesFor("what else")).toHaveLength(0);
  expect(await takenIn("steer-late")).toEqual([]);
  const lines = (await transcriptOf("steer-late")).flatMap((batch) => batch.lines);
  expect(lines.filter((line) => line.type === "user" && (line.message as { content?: unknown }).content === "what else")).toHaveLength(1);
  expect(events(await turn("steer-late", "count")).at(-1)).toEqual({ type: "turn.end", text: "2 earlier messages" });
});

test("a turn waits for the answer to a message that Claude Code has started, also when the model answers late", async () => {
  const wait = QUEUED_TURN.ms;
  QUEUED_TURN.ms = 300;
  scripted.control.slowQueuedTurn = 1_500;
  try {
    let second: Promise<SessionOutput[]> | undefined;
    const outputs = await turn("steer-slow", 'late call sleep {"seconds":608}', (output) => {
      if (output.type === "tool.call") second ??= turn("steer-slow", "are you there");
      return undefined;
    });

    expect(types(outputs)).toEqual(["message.user", "tool.call", "tool.result", "message.user", "turn.end"]);
    expect(events(outputs).at(-1)).toEqual({ type: "turn.end", text: "You said: are you there" });
    expect(textOf(outputs)).toBe(`${WOKEN}You said: are you there`);
    await second;
    expect(queriesFor("are you there")).toHaveLength(0);
  } finally {
    QUEUED_TURN.ms = wait;
    delete scripted.control.slowQueuedTurn;
  }
});

test("a message that Claude Code held when it stopped starts the next turn, when the turn calls no further tool", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer-crash", 'crash sleep {"seconds":603}', (output) => {
      if (output.type === "tool.call") second = hangingTurn("steer-crash");
      return undefined;
    })
  );

  expect(first.map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "turn.end"]);
  expect(first.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringMatching(/^Recovered: \[Recovery\]/) });
  expect(types(await (second as Promise<SessionOutput[]>))).toEqual(["message.user", "turn.cancelled"]);
  expect(await takenIn("steer-crash")).toEqual([]);
  expect((await startedIn("steer-crash")).at(-1)).toBe(HANG);
});

test("a message that Claude Code held when it stopped goes to the next attempt, with the outcome of its next tool call", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer-retry", 'crash-then-call sleep {"seconds":604}', (output) => {
      if (output.type === "tool.call") second ??= turn("steer-retry", "second try");
      return undefined;
    })
  );

  const answer = `${WOKEN} Then you said: second try`;
  expect(first.map((output) => output.type)).toEqual([
    "message.user",
    "tool.call",
    "tool.result",
    "tool.call",
    "tool.result",
    "message.user",
    "turn.end",
  ]);
  expect(first.at(-1)).toEqual({ type: "turn.end", text: answer });
  expect(events(await (second as Promise<SessionOutput[]>)).at(-1)).toEqual({ type: "turn.end", text: answer });
  expect(await takenIn("steer-retry")).toEqual(["second try"]);
  expect(queriesFor("second try")).toHaveLength(0);
});

test("a message ends every wait of the turn until the model reads it, also a wait that starts after the call that carried it", async () => {
  const started = Date.now();
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer-waits", 'repeat 2 late call sleep {"seconds":30}', (output) => {
      if (output.type === "tool.call") second ??= turn("steer-waits", "wake up");
      return undefined;
    })
  );

  const woken = expect.objectContaining({ type: "tool.result", tool: "sleep", output: { interrupted: true } });
  expect(first.filter((output) => output.type === "tool.result")).toEqual([woken, woken]);
  expect(first.at(-1)).toEqual({ type: "turn.end", text: "You said: wake up" });
  expect(Date.now() - started).toBeLessThan(15_000);
  await second;
});

function holdToolCalls() {
  let open: () => void = () => undefined;
  scripted.control.gate = new Promise((resolve) => {
    open = resolve;
  });
  const before = scripted.queries.length;
  return {
    started: () => expect.poll(() => scripted.queries.length, { timeout: 20_000 }).toBeGreaterThan(before),
    release: () => {
      delete scripted.control.gate;
      open();
    },
  };
}

async function sendTwo(session: string) {
  const one = turn(session, "one");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const two = turn(session, "two");
  await new Promise((resolve) => setTimeout(resolve, 300));
  return [one, two];
}

test("two messages that arrive before a tool call join the turn in their order", async () => {
  const { started, release } = holdToolCalls();
  let others: Promise<SessionOutput[]>[] | undefined;
  try {
    const first = events(
      await turn("steer-two", `call ${ADD}`, async (output) => {
        if (output.type !== "message.user" || others !== undefined) return;
        others = [];
        await started();
        others.push(...(await sendTwo("steer-two")));
        release();
      })
    );

    const answer = 'Tool said: {"sum":5,"turn":0} Then you said: one Then you said: two';
    expect(first.slice(-3)).toEqual([
      { type: "message.user", text: "one", id: expect.any(String) },
      { type: "message.user", text: "two", id: expect.any(String) },
      { type: "turn.end", text: answer },
    ]);
    for (const other of others ?? []) expect(events(await other).at(-1)).toEqual({ type: "turn.end", text: answer });
    expect(await takenIn("steer-two")).toEqual(["one", "two"]);
  } finally {
    release();
  }
});

test("Claude Code answers the messages that it holds at the end of its turn together, and each of them joins the turn once", async () => {
  const { started, release } = holdToolCalls();
  let others: Promise<SessionOutput[]>[] | undefined;
  try {
    const first = events(
      await turn("steer-two-late", `late call ${ADD}`, async (output) => {
        if (output.type !== "message.user" || others !== undefined) return;
        others = [];
        await started();
        others.push(...(await sendTwo("steer-two-late")));
        release();
      })
    );

    const answer = "You said: one\n\ntwo";
    expect(first.slice(-3)).toEqual([
      { type: "message.user", text: "one", id: expect.any(String) },
      { type: "message.user", text: "two", id: expect.any(String) },
      { type: "turn.end", text: answer },
    ]);
    for (const other of others ?? []) expect(events(await other).at(-1)).toEqual({ type: "turn.end", text: answer });
    expect(await startedIn("steer-two-late")).toEqual([`late call ${ADD}`, "one\n\ntwo"]);
    expect(queriesFor("one")).toHaveLength(0);
    const conversation = await getMessages(client, { agent: "coder", session: "steer-two-late" });
    expect(conversation.filter((message) => message.role === "user").map((message) => message.content)).toEqual([
      `late call ${ADD}`,
      "one",
      "two",
    ]);
  } finally {
    release();
  }
});

test("a message that waits when the model asks a question withdraws the question, and the model reads it with the result", async () => {
  const question = {
    question: "Which color?",
    options: [
      { label: "Red", description: "A warm color." },
      { label: "Blue", description: "A cool color." },
    ],
  };
  const { started, release } = holdToolCalls();
  let second: Promise<SessionOutput[]> | undefined;
  try {
    const first = events(
      await turn("steer-question", `call ask_question ${JSON.stringify(question)}`, async (output) => {
        if (output.type !== "message.user" || second !== undefined) return;
        await started();
        second = turn("steer-question", "never mind the color");
        await new Promise((resolve) => setTimeout(resolve, 300));
        release();
      })
    );

    expect(first.map((output) => output.type)).toEqual(["message.user", "tool.call", "tool.result", "message.user", "turn.end"]);
    expect(first.at(-1)).toEqual({ type: "turn.end", text: `${WOKEN} Then you said: never mind the color` });
    await second;
    const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "coder", session: "steer-question" }));
    expect(await handle.query(OPEN_QUESTION_QUERY)).toBeNull();
  } finally {
    release();
  }
});

test("a message that waits when a call of no_reply ends the turn starts the next turn", async () => {
  const { started, release } = holdToolCalls();
  let second: Promise<SessionOutput[]> | undefined;
  try {
    const first = events(
      await turn("steer-silent", "call no_reply {}", async (output) => {
        if (output.type !== "message.user" || second !== undefined) return;
        await started();
        second = hangingTurn("steer-silent");
        await new Promise((resolve) => setTimeout(resolve, 300));
        release();
      })
    );

    expect(first.at(-1)).toEqual({ type: "turn.end", text: "" });
    expect(types(await (second as Promise<SessionOutput[]>))).toEqual(["message.user", "turn.cancelled"]);
    expect(await takenIn("steer-silent")).toEqual([]);
    expect(await startedIn("steer-silent")).toEqual(["call no_reply {}", HANG]);
  } finally {
    release();
  }
});

test("a message that Claude Code holds when its turn fails starts the next turn", async () => {
  let second: Promise<SessionOutput[]> | undefined;
  const first = events(
    await turn("steer-failed", 'failing call sleep {"seconds":606}', (output) => {
      if (output.type === "tool.call") second ??= hangingTurn("steer-failed");
      return undefined;
    })
  );

  expect(first.at(-1)).toEqual({ type: "turn.error", message: REFUSED });
  expect(types(await (second as Promise<SessionOutput[]>))).toEqual(["message.user", "turn.cancelled"]);
  expect(await startedIn("steer-failed")).toEqual(['failing call sleep {"seconds":606}', HANG]);
});

test("a message from a channel joins a Claude Code turn", async () => {
  const { session, delivery } = await eve.sessions.create({ message: 'call sleep {"seconds":607}' });
  for await (const event of delivery.stream()) {
    if (event.type === "call.started") break;
  }

  const second = await session.send("hello from the channel");
  expect(await second.result()).toMatchObject({
    outcome: "handled",
    reply: `${WOKEN} Then you said: hello from the channel`,
  });
  expect(queriesFor("hello from the channel")).toHaveLength(0);
});

test("a message that waits when a turn is cancelled starts the next turn", async () => {
  const ref = { agent: "coder", session: "steer-cancel" };
  let second: Promise<SessionOutput[]> | undefined;
  const outputs = await turn("steer-cancel", HANG, async (output) => {
    if (output.type !== "text.delta" || second !== undefined) return;
    second = hangingTurn("steer-cancel");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  });

  expect(types(outputs)).toEqual(["message.user", "turn.cancelled"]);
  expect(types(await (second as Promise<SessionOutput[]>))).toEqual(["message.user", "turn.cancelled"]);
  expect(await startedIn("steer-cancel")).toEqual([HANG, HANG]);
});

test("a question of the model waits for the person, and the answer is the result of the call", async () => {
  const ref = { agent: "coder", session: "question" };
  const question = {
    question: "Which color?",
    options: [
      { label: "Red", description: "A warm color." },
      { label: "Blue", description: "A cool color." },
    ],
  };
  const asked = events(await turn("question", `call ask_question ${JSON.stringify(question)}`)).at(-1) as {
    type: string;
    callId: string;
  };
  expect(asked.type).toBe("question.asked");

  const outputs: SessionOutput[] = [];
  for await (const output of answerQuestion(client, { ...ref, callId: asked.callId, answer: "Blue" })) outputs.push(output);
  expect(events(outputs).at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Blue") });
});

test("a cancel stops Claude Code, and the session takes the next message", async () => {
  const ref = { agent: "coder", session: "cancel" };
  const started = Date.now();
  let cancelled = false;
  const outputs = await turn("cancel", HANG, async (output) => {
    if (output.type !== "text.delta" || cancelled) return;
    cancelled = true;
    expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  });

  expect(Date.now() - started).toBeLessThan(20_000);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(queriesFor(HANG)[0]?.options.abortController.signal.aborted).toBe(true);

  const next = await turn("cancel", "hello");
  expect(textOf(next)).toBe("You said: hello");
});

test("a cancel reaches the signal of an unsandboxed Claude Code tool", async () => {
  const ref = { agent: "coder", session: "abortable-tool" };
  const marker = path.join(root, "claude-abort");
  const pending = turn(ref.session, `call abortable ${JSON.stringify({ marker })}`);
  await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true);
  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  expect((await pending).at(-1)).toMatchObject({ type: "turn.cancelled" });
  // The Claude turn activity and the tool receive cancellation on separate heartbeats.
  await expect.poll(() => readFileSync(marker, "utf8"), { timeout: 10_000 }).toBe("aborted");
  expect(events(await turn(ref.session, "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("a cancel during a tool call ends the turn as cancelled, also when the model could answer at once", async () => {
  const ref = { agent: "coder", session: "cancel-tool" };
  let cancelled = false;
  const outputs = events(
    await turn("cancel-tool", 'call sleep {"seconds":600}', async (output) => {
      if (output.type !== "tool.call" || cancelled) return;
      cancelled = true;
      expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
    })
  );

  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(outputs.map((output) => output.type)).not.toContain("turn.end");
  expect(events(await turn("cancel-tool", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("the end of a session during a tool call publishes no error for the turn", async () => {
  const ref = { agent: "coder", session: "end-tool" };
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  await turn("end-tool", 'call sleep {"seconds":600}', async (output) => {
    if (output.type === "tool.call") await endSession(client, ref);
  }).catch(() => undefined);

  await expect(handle.result()).rejects.toThrow();
  const page = await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0);
  const types = page.events.map(([, event]) => event.type);
  expect(types).toContain("tool.call");
  expect(types).not.toContain("turn.error");
});

test("a turn that fails while a question waits withdraws the question", async () => {
  const ref = { agent: "coder", session: "failed-question" };
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  const question = { question: "Which color?", options: [{ label: "Red", description: "Warm." }, { label: "Blue", description: "Cool." }] };
  const asked = events(await turn("failed-question", `crash-during ask_question ${JSON.stringify(question)}`)).at(-1);
  expect(asked).toMatchObject({ type: "question.asked" });
  expect(await handle.query(OPEN_QUESTION_QUERY)).toEqual(expect.any(String));

  broken = true;
  try {
    scripted.crash();
    await expect.poll(() => handle.query(OPEN_QUESTION_QUERY), { timeout: 30_000 }).toBeNull();
  } finally {
    broken = false;
  }
  const page = await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0);
  expect(page.events.at(-1)?.[1]).toEqual({ type: "turn.error", message: "The Agent SDK is gone.", at: expect.any(Number) });

  expect(events(await turn("failed-question", "Blue")).at(-1)).toEqual({ type: "turn.end", text: "You said: Blue" });
});

test("the session takes nothing from an attempt of the activity that a later attempt replaced", async () => {
  const ref = { agent: "coder", session: "attempts" };
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  let turnId = "";
  let checked = false;
  let refusal: unknown;
  let kept = "";
  const outputs = await turn("attempts", HANG, async (output) => {
    if (output.type === "message.user") turnId = output.id as string;
    if (output.type !== "text.delta" || checked) return;
    checked = true;
    await handle.signal(CLAUDE_TRANSCRIPT_SIGNAL, { turn: turnId, attempt: 5, lines: [], bytes: 0 });
    const stale = { turn: turnId, attempt: 1 };
    await handle.signal(CLAUDE_TRANSCRIPT_SIGNAL, { ...stale, lines: [{ type: "user", uuid: "from-the-old-attempt" }], bytes: 10 });
    refusal = await handle
      .executeUpdate(CLAUDE_TOOL_UPDATE, { args: [{ ...stale, callId: "old-call", tool: "add", input: { a: 1, b: 1 } }] })
      .then(
        () => undefined,
        (error: unknown) => error
      );
    kept = JSON.stringify((await handle.query<ClaudeSessionPage, [number]>(CLAUDE_SESSION_QUERY, 0)).batches);
    await cancelTurn(client, ref);
  });

  expect(String((refusal as { cause?: Error })?.cause?.message)).toContain("A later attempt of the turn's activity runs.");
  expect(kept).not.toContain("from-the-old-attempt");
  expect(events(outputs).map((output) => output.type)).not.toContain("tool.call");
  expect(outputs.at(-1)).toMatchObject({ type: "turn.cancelled" });
});

test("a turn that Claude Code ends with an error fails with its reason, and the session stays open", async () => {
  expect(events(await turn("refused", "refused")).at(-1)).toEqual({ type: "turn.error", message: REFUSED });
  expect(queriesFor("refused")).toHaveLength(1);
  expect(events(await turn("refused", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("a turn that hits maxSteps gets one tool-less wrap-up call to write its final answer", async () => {
  const outputs = await turn("max-turns", "max-turns");
  const end = events(outputs).at(-1);
  expect(end).toEqual({ type: "turn.end", text: "Wrapped up after step limit." });
  expect(textOf(outputs)).toBe("Wrapped up after step limit.");

  const first = queriesFor("max-turns").at(-1);
  const wrap = queriesFor(MAX_TURNS_WRAP_UP_PROMPT).at(-1);
  expect(wrap?.options.resume).toBe(first?.options.sessionId);
  expect(wrap?.options.mcpServers).toBeUndefined();
  expect(wrap?.options.allowedTools).toEqual([]);
  expect(wrap?.options.maxTurns).toBe(1);
});

test("a turn that hits maxSteps and produces no wrap-up text fails instead of ending empty", async () => {
  scripted.control.emptyWrapUp = true;
  try {
    const failed = events(await turn("max-turns-empty", "max-turns"));
    expect(failed.at(-1)).toEqual({
      type: "turn.error",
      message: "The turn reached its step limit without writing a final answer.",
    });
  } finally {
    scripted.control.emptyWrapUp = false;
  }
  expect(events(await turn("max-turns-empty", "hello")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("a long session continues as a new run and carries the transcript", async () => {
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "coder", session: "long-session" }));
  const runs = new Set<string>();
  for (let index = 0; index < 8; index++) {
    expect(events(await turn("long-session", `call ${ADD}`)).at(-1)).toMatchObject({ type: "turn.end" });
    runs.add((await handle.describe()).runId);
  }

  expect(runs.size).toBeGreaterThan(1);
  expect(events(await turn("long-session", "count")).at(-1)).toEqual({ type: "turn.end", text: "8 earlier messages" });
});

test("a turn that makes the transcript long ends with a summary, and the conversation continues in a new Claude Code session", async () => {
  const ref = { agent: "coder", session: "full" };
  expect(5 * 250_000).toBeGreaterThan(CLAUDE_TRANSCRIPT_LIMIT_BYTES);
  const long = await turn("full", "write 5");
  expect(events(long).map((output) => output.type)).toEqual([
    "message.user",
    "context.started",
    "context.settled",
    "turn.end",
  ]);
  expect(events(long)[2]).toMatchObject({ outcome: "completed", stage: "summary-only" });
  expect(textOf(long)).toBe("Written.");

  const first = queriesFor("write 5").at(-1);
  const summary = queriesFor(HANDOFF_REQUEST).at(-1);
  expect(summary?.options.resume).toBe(first?.options.sessionId);
  expect(summary?.options.mcpServers).toBeUndefined();
  expect(summary?.options.maxTurns).toBe(1);
  expect(await getMessages(client, ref)).toEqual([
    { role: "user", content: "Summary of our conversation so far:" },
    { role: "assistant", content: "SUMMARY of 1 messages" },
    { role: "user", content: "write 5" },
    { role: "assistant", content: "Written." },
  ]);

  const answer = "You said: Summary of our conversation so far:\nSUMMARY of 1 messages\n\nhello";
  const next = await turn("full", "hello");
  expect(textOf(next)).toBe(answer);
  expect(events(next).map((output) => output.type)).toEqual(["message.user", "turn.end"]);
  const fresh = scripted.queries.at(-1);
  expect(fresh?.options.resume).toBeUndefined();
  expect(fresh?.options.sessionId).not.toBe(first?.options.sessionId);
  expect(events(await turn("full", "count")).at(-1)).toEqual({ type: "turn.end", text: "1 earlier messages" });
  expect(scripted.queries.at(-1)?.options.resume).toBe(fresh?.options.sessionId);
});

test("a summary that fails leaves the conversation as it was, and the next turn asks again", async () => {
  scripted.control.failSummary = true;
  try {
    const long = events(await turn("summary-fails", "write 5"));
    expect(long.map((output) => output.type)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
    expect(long[2]).toMatchObject({ outcome: "failed", message: REFUSED });
    expect(long.at(-1)).toEqual({ type: "turn.end", text: "Written." });
    const failed = events(await turn("summary-fails", "hello"));
    expect(failed.at(-1)).toEqual({ type: "turn.error", message: REFUSED });
  } finally {
    scripted.control.failSummary = false;
  }

  const outputs = events(await turn("summary-fails", "hello again"));
  expect(outputs.map((output) => output.type)).toEqual(["message.user", "context.started", "context.settled", "turn.end"]);
  expect(outputs.at(-1)).toEqual({
    type: "turn.end",
    text: "You said: Summary of our conversation so far:\nSUMMARY of 1 messages\n\nhello again",
  });
});

test("a session whose every turn makes the transcript long still continues as new", async () => {
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "coder", session: "heavy-turns" }));
  const runs = new Set<string>();
  for (let index = 0; index < 4; index++) {
    expect(events(await turn("heavy-turns", "write 5")).map((output) => output.type)).toEqual([
      "message.user",
      "context.started",
      "context.settled",
      "turn.end",
    ]);
    runs.add((await handle.describe()).runId);
  }
  expect(runs.size).toBeGreaterThan(1);
});

test("a turn that fills the model's context ends with a summary, at 100,000 tokens when nobody knows the window", async () => {
  try {
    scripted.control.contextTokens = 99_999;
    expect(types(await turn("context", "hello"))).toEqual(["message.user", "turn.end"]);
    const first = scripted.queries.at(-1);

    scripted.control.contextTokens = 100_000;
    const full = await turn("context", "hello again");
    expect(types(full)).toEqual(SUMMARIZED);
    expect(events(full)[1]).toMatchObject({ type: "context.started", kind: "compaction", inputTokens: 100_000 });
    expect(events(full)[2]).toMatchObject({ outcome: "completed", stage: "summary-only" });
    expect(textOf(full)).toBe("You said: hello again");
    expect(queriesFor(HANDOFF_REQUEST).at(-1)?.options.resume).toBe(first?.options.sessionId);

    scripted.control.contextTokens = 2_000;
    const next = await turn("context", "hello");
    expect(types(next)).toEqual(["message.user", "turn.end"]);
    expect(textOf(next)).toBe("You said: Summary of our conversation so far:\nSUMMARY of 2 messages\n\nhello");
    expect(scripted.queries.at(-1)?.options.resume).toBeUndefined();
    expect(scripted.queries.at(-1)?.options.sessionId).not.toBe(first?.options.sessionId);
    expect(types(await turn("context", "count"))).toEqual(["message.user", "turn.end"]);
  } finally {
    delete scripted.control.contextTokens;
  }
});

test("the agent's compaction threshold is a share of its model's context window", async () => {
  try {
    scripted.control.contextTokens = 79_999;
    expect(types(await turn("window", "hello", undefined, "windowed"))).toEqual(["message.user", "turn.end"]);
    scripted.control.contextTokens = 80_000;
    const full = await turn("window", "hello again", undefined, "windowed");
    expect(types(full)).toEqual(SUMMARIZED);
    expect(events(full)[1]).toMatchObject({ inputTokens: 80_000 });
  } finally {
    delete scripted.control.contextTokens;
  }
});

test("a summary of a full context that fails leaves the conversation as it was, and the next turn asks again", async () => {
  try {
    scripted.control.contextTokens = 150_000;
    scripted.control.failSummary = true;
    const full = events(await turn("context-fails", "hello"));
    expect(full.map((output) => output.type)).toEqual(SUMMARIZED);
    expect(full[2]).toMatchObject({ outcome: "failed", message: REFUSED });
    expect(full.at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
    const first = scripted.queries.findLast((query) => query.first === "hello");

    scripted.control.failSummary = false;
    const next = events(await turn("context-fails", "count"));
    expect(next.map((output) => output.type)).toEqual(SUMMARIZED);
    expect(next[0]).toMatchObject({ type: "message.user" });
    expect(next.at(-1)).toEqual({ type: "turn.end", text: "1 earlier messages" });
    expect(queriesFor("count").at(-1)?.options.resume).toBe(first?.options.sessionId);
  } finally {
    scripted.control.failSummary = false;
    delete scripted.control.contextTokens;
  }
});

test("a turn that reports no usage summarizes for the size of the transcript alone", async () => {
  try {
    scripted.control.contextTokens = null;
    expect(types(await turn("no-usage", "write 2"))).toEqual(["message.user", "turn.end"]);
    const long = events(await turn("no-usage", "write 3"));
    expect(long.map((output) => output.type)).toEqual(SUMMARIZED);
    const started = long[1] as { inputTokens: number };
    expect(started.inputTokens).toBeGreaterThan((5 * 250_000) / 4);
    expect(started.inputTokens).toBeLessThan((5 * 250_000) / 4 + 1_000);
  } finally {
    delete scripted.control.contextTokens;
  }
});

test("a line that the session got twice counts once toward the size of the transcript", async () => {
  expect(6 * 250_000).toBeGreaterThan(CLAUDE_TRANSCRIPT_LIMIT_BYTES);
  expect(types(await turn("twice", "write 3 twice"))).toEqual(["message.user", "turn.end"]);

  const batches = await transcriptOf("twice");
  const lines = batches.flatMap((batch) => batch.lines);
  expect(lines.filter((line) => String(line.filler).length === 250_000)).toHaveLength(3);
  expect(lines.filter((line) => line.filler === "new")).toHaveLength(3);
  expect(new Set(lines.map((line) => line.uuid)).size).toBe(lines.length);
  const kept = batches.reduce((sum, batch) => sum + batch.bytes, 0);
  expect(kept).toBe(lines.reduce((sum, line) => sum + Buffer.byteLength(JSON.stringify(line)), 0));
  expect(kept).toBeLessThan(CLAUDE_TRANSCRIPT_LIMIT_BYTES);

  expect(types(await turn("twice", "write 2"))).toEqual(SUMMARIZED);
});

test("a turn in Claude Code reads what memory recalled, offers the slot's tools, and memory captures the turn", async () => {
  const log = path.join(root, "claude-memory.log");
  process.env.TEVE_TEST_CLAUDE_MEMORY_LOG = log;
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "recaller", session: "remembers", text: "hello again" })) {
    outputs.push(output);
  }
  expect(outputs.at(-1)?.type).toBe("turn.end");

  const query = scripted.queries.findLast((candidate) => candidate.first.endsWith("hello again"));
  expect(query?.first).toBe('Recalled from memory "memory". This is stored context, not a new message:\n\nREMEMBER: the gate code is 2290\n\nhello again');
  expect(Object.keys(query?.tools ?? {})).toContain("memory__lookup");

  for (let tries = 0; tries < 100 && !existsSync(log); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  const [captured] = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown[]);
  expect(captured?.[0]).toEqual({ role: "user", content: "hello again" });
  expect(captured?.[1]).toMatchObject({ role: "assistant" });
  delete process.env.TEVE_TEST_CLAUDE_MEMORY_LOG;
});

test("the runs of these sessions replay on this version's workflow", async () => {
  for (const session of ["context", "twice", "full", "long-session", "steer", "steer-queue", "steer-late", "steer-crash", "steer-retry", "steer-cancel", "steer-waits", "steer-two", "steer-two-late", "steer-question", "steer-silent", "steer-failed", "steer-slow"]) {
    const workflowId = sessionWorkflowId({ agent: "coder", session });
    const runs = async () => {
      const found: string[] = [];
      for await (const run of client.workflow.list({ query: `WorkflowId = "${workflowId}"` })) found.push(run.runId);
      return found;
    };
    await expect.poll(async () => (await runs()).length, { timeout: 20_000 }).toBeGreaterThan(session === "long-session" ? 1 : 0);
    await endSession(client, { agent: "coder", session });
    for (const runId of await runs()) {
      const history = await client.workflow.getHandle(workflowId, runId).fetchHistory();
      await expect(
        Worker.runReplayHistory(
          {
            workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)),
            bundlerOptions: workflowBundlerOptions,
          },
          history,
          workflowId
        )
      ).resolves.toBeUndefined();
    }
  }
}, 180_000);

test("explicit turn cadence gives Claude Code the same MCP declarations on retry", async () => {
  const first = 'crash-then-call echo {"text":"recorded"}';
  const outcomes = await turn("durable-retry", first, undefined, "durable");
  expect(outcomes.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("recorded") });
  const queries = scripted.queries.filter(({ first: text }) => text === first || text.startsWith("[Recovery]"));
  const attempts = queries.slice(-2);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.tools.echo).toEqual(attempts[1]?.tools.echo);
  expect(attempts[1]?.tools.echo?.properties).toHaveProperty("text");
});

test("explicit turn cadence rejects dynamic model settings that Claude Code cannot apply", async () => {
  expect((await turn("unsupported-selection", "hello", undefined, "durable")).at(-1)).toMatchObject({
    type: "turn.error",
    message: expect.stringContaining("can only select a model ID on the Claude Code harness"),
  });
});

test.each(["agent", "tool"] as const)("Claude Code refuses %s approval on load", async (kind) => {
  const project = copyFixture();
  try {
    writeFileSync(path.join(project, "agents/weather/agent/agent.ts"),
      `export default { model: "mock", harness: "claude-code"${kind === "agent" ? ", approval: () => true" : ""} };`);
    if (kind === "tool") {
      writeFileSync(path.join(project, "agents/weather/agent/tools/gate.ts"),
        'export default { description: "Test", inputSchema: {}, execute: () => "done", approval: () => true };');
    }
    expect(await new AgentRegistry(project).load()).toEqual([
      expect.stringMatching(/tool approval requires .*native harness/),
    ]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test("a session whose agent leaves Claude Code continues on teve's own loop, with what was said", async () => {
  const first = await turn("moving", "hello there", undefined, "mover");
  expect(first.at(-1)).toEqual({ type: "turn.end", text: "You said: hello there" });
  const asked = scripted.queries.length;

  writeFileSync(path.join(root, "agents", "mover", "agent.ts"), 'export default { model: "native-mock" };');
  expect(await registry.load()).toEqual([]);
  try {
    const second = await turn("moving", "say moved", undefined, "mover");
    expect(second.at(-1)).toEqual({ type: "turn.end", text: "moved" });
    expect(scripted.queries.length).toBe(asked);
    const prompt = JSON.stringify(nativeMock.model.doStreamCalls.at(-1)?.prompt);
    expect(prompt).toContain("hello there");
    expect(prompt).toContain("You said: hello there");
    expect(await getMessages(client, { agent: "mover", session: "moving" })).toEqual([
      { role: "user", content: "hello there" },
      { role: "assistant", content: "You said: hello there" },
      { role: "user", content: "say moved" },
      { role: "assistant", content: [{ type: "text", text: "moved" }] },
    ]);
    const third = await turn("moving", "again", undefined, "mover");
    expect(third.at(-1)).toEqual({ type: "turn.end", text: "You said: again" });
    expect(scripted.queries.length).toBe(asked);
  } finally {
    writeFileSync(path.join(root, "agents", "mover", "agent.ts"), MOVER_ON_CLAUDE_CODE);
    await registry.load();
  }
});

test("Claude Code exposes readOnlyHint only on readOnly tools and caps parallel bursts at CLAUDE_TOOL_CONCURRENCY", async () => {
  const dir = path.join(root, "agents", "parallel-coder");
  const readStatsFile = path.join(root, "parallel-read-stats.json");
  const writeStatsFile = path.join(root, "parallel-write-stats.json");
  mkdirSync(path.join(dir, "tools"), { recursive: true });
  mkdirSync(path.join(dir, "skills"), { recursive: true });
  writeFileSync(path.join(dir, "agent.ts"), MOVER_ON_CLAUDE_CODE);
  writeFileSync(path.join(dir, "instructions.md"), "You run tools in parallel.");
  writeFileSync(path.join(dir, "skills", "demo.md"), "# Demo skill\nRead-only instructions.");
  writeFileSync(path.join(dir, "tools", "glob.ts"), 'export { default } from "@nautilusengineering/teve/tools/glob";\n');
  writeFileSync(path.join(dir, "tools", "grep.ts"), 'export { default } from "@nautilusengineering/teve/tools/grep";\n');
  writeFileSync(path.join(dir, "tools", "web_fetch.ts"), 'export { default } from "@nautilusengineering/teve/tools/web_fetch";\n');
  writeFileSync(path.join(dir, "tools", "read_task.ts"), 'export { default } from "@nautilusengineering/teve/tools/read_task";\n');
  writeFileSync(path.join(dir, "tools", "ask_question.ts"), 'export { default } from "@nautilusengineering/teve/tools/ask_question";\n');
  writeFileSync(path.join(dir, "tools", "no_reply.ts"), 'export { default } from "@nautilusengineering/teve/tools/no_reply";\n');
  const probeSource = (statsFile: string, readOnly: boolean) => `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";
const statsFile = ${JSON.stringify(statsFile)};
const readStats = () =>
  existsSync(statsFile)
    ? (JSON.parse(readFileSync(statsFile, "utf8")) as { active: number; peak: number; total: number })
    : { active: 0, peak: 0, total: 0 };
export default defineTool({
  description: "Record peak concurrent executions.",
  ${readOnly ? "readOnly: true," : ""}
  inputSchema: z.object({ ms: z.number() }),
  async execute({ ms }, ctx) {
    const stats = readStats();
    stats.active += 1;
    stats.total += 1;
    if (stats.active > stats.peak) stats.peak = stats.active;
    writeFileSync(statsFile, JSON.stringify(stats));
    try {
      await setTimeout(ms, undefined, { signal: ctx.abortSignal });
      return "ok";
    } finally {
      const after = readStats();
      after.active -= 1;
      writeFileSync(statsFile, JSON.stringify(after));
    }
  },
});
`;
  writeFileSync(path.join(dir, "tools", "read_probe.ts"), probeSource(readStatsFile, true));
  writeFileSync(path.join(dir, "tools", "write_probe.ts"), probeSource(writeStatsFile, false));
  expect(await registry.load()).toEqual([]);
  try {
    const outputs = await turn("parallel-burst", 'parallel 6 read_probe {"ms":250}', undefined, "parallel-coder");
    expect(outputs.at(-1)).toEqual({
      type: "turn.end",
      text: "Parallel said: ok,ok,ok,ok,ok,ok",
    });
    const query = scripted.queries.at(-1)!;
    expect(query.annotations.read_probe).toEqual({ readOnlyHint: true });
    expect(query.annotations.glob).toEqual({ readOnlyHint: true });
    expect(query.annotations.grep).toEqual({ readOnlyHint: true });
    expect(query.annotations.web_fetch).toEqual({ readOnlyHint: true });
    expect(query.annotations.read_task).toEqual({ readOnlyHint: true });
    expect(query.annotations.load_skill).toEqual({ readOnlyHint: true });
    expect(query.annotations.write_probe).toBeUndefined();
    expect(query.annotations.ask_question).toBeUndefined();
    expect(query.annotations.no_reply).toBeUndefined();

    const readStats = JSON.parse(readFileSync(readStatsFile, "utf8")) as { peak: number; total: number };
    expect(readStats.total).toBe(6);
    expect(readStats.peak).toBe(CLAUDE_TOOL_CONCURRENCY);

    const writeOutputs = await turn("parallel-serial", 'parallel 3 write_probe {"ms":80}', undefined, "parallel-coder");
    expect(writeOutputs.at(-1)).toEqual({
      type: "turn.end",
      text: "Parallel said: ok,ok,ok",
    });
    const writeStats = JSON.parse(readFileSync(writeStatsFile, "utf8")) as { peak: number; total: number };
    expect(writeStats.total).toBe(3);
    expect(writeStats.peak).toBe(1);

    const workflowId = sessionWorkflowId({ agent: "parallel-coder", session: "parallel-burst" });
    const { raw } = await client.workflow.getHandle(workflowId).describe();
    const runId = raw.workflowExecutionInfo?.firstRunId;
    if (!runId) throw new Error("The concurrency test session has no first execution run ID.");
    const history = await client.workflow.getHandle(workflowId, runId).fetchHistory();
    expect(history.events?.filter(({ activityTaskScheduledEventAttributes: activity }) =>
      activity?.activityType?.name === "runTool")).toHaveLength(6);
    await expect(
      Worker.runReplayHistory(
        {
          workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)),
          bundlerOptions: workflowBundlerOptions,
        },
        history,
        workflowId
      )
    ).resolves.toBeUndefined();

    writeFileSync(readStatsFile, JSON.stringify({ active: 0, peak: 0, total: 0 }));
    const cancelRef = { agent: "parallel-coder", session: "parallel-cancel" };
    let cancelling = false;
    const cancelOutputs = await turn(
      "parallel-cancel",
      'parallel 6 read_probe {"ms":5000}',
      async (output) => {
        if (cancelling || output.type !== "tool.call") return;
        cancelling = true;
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const current = JSON.parse(readFileSync(readStatsFile, "utf8")) as { peak: number; total: number };
          if (current.total >= CLAUDE_TOOL_CONCURRENCY) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(await cancelTurn(client, cancelRef)).toEqual({ status: "accepted" });
      },
      "parallel-coder"
    );
    expect(types(cancelOutputs)).toContain("turn.cancelled");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const afterCancel = JSON.parse(readFileSync(readStatsFile, "utf8")) as { peak: number; total: number };
    expect(afterCancel.total).toBe(CLAUDE_TOOL_CONCURRENCY);
    expect(afterCancel.peak).toBe(CLAUDE_TOOL_CONCURRENCY);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(readStatsFile, { force: true });
    rmSync(writeStatsFile, { force: true });
    await registry.load();
  }
});


test("Claude Code reports uncached input and output to the session usage limit", async () => {
  try {
    scripted.control.contextTokens = 4_000;
    const initial = scripted.queries.length;
    expect((await turn("claude-budget", "hello", undefined, "coder-budget")).at(-1)).toMatchObject({ type: "turn.end" });
    expect((await turn("claude-budget", "blocked", undefined, "coder-budget")).at(-1)).toMatchObject({
      type: "turn.error",
      error: { details: { total: { inputTokens: 4_000, outputTokens: 5, cacheReadTokens: 3_995, cacheWriteTokens: 2 } } },
    });
    expect(scripted.queries).toHaveLength(initial + 1);
  } finally {
    delete scripted.control.contextTokens;
  }
});
