import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Client, WorkflowUpdateStage } from "@temporalio/client";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { dynamicMemos } from "../src/dynamic-step.js";
import { applyStepDelta, carriedDynamicMemos, DYNAMIC_FRAME_BYTES, dynamicPage, type DynamicPageCursor, stepDelta } from "../src/dynamic-state.js";
import { createActivities } from "../src/activities.js";
import { DEFAULT_TASK_QUEUE, MESSAGE_UPDATE, SESSION_WORKFLOW, type AgentManifest, type DynamicFrame, type MessageInput, type TurnOutcome } from "../src/types.js";
import { type SessionOutput, cancelTurn, getMessages, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import type { ResolveTurn } from "../src/loader.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
type ModelPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
const callPart = (toolName: string, input: object, toolCallId: string): ModelPart => ({
  type: "tool-call", toolName, toolCallId, input: JSON.stringify(input),
});
const streamOf = (parts: ModelPart[], reason: "tool-calls" | "stop") => ({
  stream: convertArrayToReadableStream<ModelPart>([
    { type: "stream-start", warnings: [] },
    ...parts,
    {
      type: "finish",
      finishReason: { unified: reason, raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
    },
  ]),
});
const stepFirst = new MockLanguageModelV4({
  modelId: "step-script", provider: "anthropic.messages",
  doStream: async () => streamOf([
    callPart("change", { one: "first input" }, "change-0"),
    callPart("sleep", { seconds: 60 }, "sleep-0"),
    callPart("withdrawn", {}, "withdrawn-0"),
  ], "tool-calls"),
});
const stepVip = new MockLanguageModelV4({
  modelId: "step-script-vip", provider: "openai.responses",
  doStream: async ({ prompt }) => JSON.stringify(prompt).includes("second result")
    ? streamOf([
        { type: "text-start", id: "final" }, { type: "text-delta", id: "final", delta: "settled" },
        { type: "text-end", id: "final" },
      ], "stop")
    : streamOf([
        callPart("change", { two: "second input" }, "change-1"),
        callPart("introduced", {}, "introduced-1"),
      ], "tool-calls"),
});
const textParts = (text: string): ModelPart[] => [
  { type: "text-start", id: "hook-text" },
  { type: "text-delta", id: "hook-text", delta: text },
  { type: "text-end", id: "hook-text" },
];
const hookModel = new MockLanguageModelV4({
  modelId: "hooks-script", provider: "anthropic.messages",
  doStream: async ({ prompt }) => {
    const text = JSON.stringify(prompt);
    if (text.includes("structured proof")) {
      return text.includes('"toolName":"echo"')
        ? streamOf([callPart("eve__reply", { status: "ok" }, "structured-reply")], "tool-calls")
        : streamOf([...textParts("This would satisfy the custom stop."), callPart("echo", {}, "structured-echo")], "tool-calls");
    }
    if (text.includes("ephemeral context")) {
      const answer = text.includes("stop early") ? "This is enough text to settle the turn." :
        text.includes("broken stop") ? "stop callback failed" : text.includes("retry hooks") ? "retry stop" : "saving";
      return streamOf([...textParts(answer), callPart("echo", {}, "hook-first")], "tool-calls");
    }
    if (text.includes("hard cap")) return streamOf([callPart("echo", {}, "hook-second")], "tool-calls");
    return streamOf(textParts("finished"), "stop");
  },
});
const budgetModel = new MockLanguageModelV4({
  modelId: "budget",
  doStream: async ({ prompt }) => {
    const steps = prompt.filter(({ role }) => role === "tool").length;
    return steps < 14 ? streamOf([callPart("echo", {}, `budget-${steps}`)], "tool-calls")
      : streamOf(textParts("finished all steps"), "stop");
  },
});
const revisionModel = new MockLanguageModelV4({
  modelId: "revision",
  doStream: async ({ prompt }) => {
    const system = prompt[0]?.content;
    if (system === "Memo: old") {
      const instructions = `${root}/agents/revision/instructions.ts`;
      const tool = `${root}/agents/revision/tools/changed.ts`;
      writeFileSync(instructions, readFileSync(instructions, "utf8").replace('"old"', '"new"'));
      writeFileSync(tool, readFileSync(tool, "utf8").replace('"old result"', '"new result"'));
      expect(await registry.load()).toEqual([]);
      return streamOf([callPart("stable", {}, "stable"), callPart("changed", {}, "changed")], "tool-calls");
    }
    return streamOf(textParts(system === "Memo: new" ? "used the new revision" : "used stale memos"), "stop");
  },
});
const endsTurnModel = new MockLanguageModelV4({
  modelId: "ends-turn",
  doStream: async ({ prompt }) => {
    const last = JSON.stringify(prompt.at(-1));
    if (prompt.at(-1)?.role === "tool") {
      return streamOf(textParts(last.includes("Write the question.") ? "I could not ask." : "continued after the call"), "stop");
    }
    const conditional = last.match(/conditional (direct|deferred) (\w+)/);
    if (conditional) {
      const input = { choice: conditional[2] };
      return streamOf([conditional[1] === "direct"
        ? callPart("decide", input, "decision")
        : callPart("teve__tool", { name: "decide_later", input }, "decision")], "tool-calls");
    }
    if (last.includes("ask deferred")) {
      const question = last.includes("badly") ? "" : "Which repo?";
      return streamOf([callPart("teve__tool", { name: "ask_later", input: { question } }, "deferred-ask")], "tool-calls");
    }
    if (last.includes("deploy then ask")) {
      const tool = `${root}/agents/ends-turn/tools/changed.ts`;
      writeFileSync(tool, readFileSync(tool, "utf8").replace('"old result"', '"new result"'));
      expect(await registry.load()).toEqual([]);
      return streamOf([
        ...textParts("One question first."),
        callPart("changed", {}, "deploy-changed"), callPart("ask_user", { question: "Which repo?" }, "deploy-ask"),
      ], "tool-calls");
    }
    if (last.includes("ask badly")) return streamOf([callPart("ask_user", { question: "" }, "bad-ask")], "tool-calls");
    if (last.includes("ask for data")) return streamOf([callPart("ask_user", { question: "Which repo?" }, "data-ask")], "tool-calls");
    if (last.includes("ask while steered")) {
      return streamOf([
        callPart("sleep", { seconds: 60 }, "steered-sleep"), callPart("ask_user", { question: "Which repo?" }, "steered-ask"),
      ], "tool-calls");
    }
    return streamOf(textParts(last.includes("use the api repo") ? "Using the api repo." : "done"), "stop");
  },
});

const templates = {
  "turn-east": "durable", "turn-west": "durable",
  "step-east": "continued", "step-west": "continued",
} as const;
class NamedRegistry extends AgentRegistry {
  private template(name: string) {
    return templates[name as keyof typeof templates];
  }

  override get(name: string) {
    const template = this.template(name);
    const agent = super.get(template ?? name);
    return template === undefined ? agent : { ...agent, manifest: { ...agent.manifest, name } };
  }

  override async resolve(name: string, at: ResolveTurn) {
    const template = this.template(name);
    if (template === undefined || name.endsWith("-west")) return super.resolve(name, at);
    const agent = await super.resolve(template, at);
    return { ...agent, manifest: { ...agent.manifest, name, instructions: `Delivered to ${name}` } };
  }
}

let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("dynamic");
  registry = new NamedRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({
    root, registry, connection: environment.nativeConnection,
    provider: new MockProviderV4({ languageModels: {
      mock: mock.model, "mock-vip": mock.vip, "step-script": stepFirst, "step-script-vip": stepVip, "hooks-script": hookModel, budget: budgetModel, revision: revisionModel, "continue-model": mock.model, "ends-turn": endsTurnModel,
    } }),
  });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const turn = async (session: string, text: string, agent = "tenant", sender?: string) => {
  const outputs: SessionOutput[] = [];
  const auth = sender === undefined ? undefined : { principalId: sender, principalType: "user", authenticator: "test", attributes: {} };
  for await (const output of sendMessage(client, { agent, session, text, ...(auth && { auth }) })) outputs.push(output);
  return outputs;
};
type Call = (typeof mock.model.doStreamCalls)[number];
const systemOf = (call: Call | undefined) => {
  const system = call?.prompt.find((message) => message.role === "system");
  return typeof system?.content === "string" ? system.content : "";
};
const toolsOf = (call: Call | undefined) => (call?.tools ?? []).map((tool) => tool.name);
const runs = () => (globalThis as { dynamicRuns?: Record<string, number> }).dynamicRuns ?? {};

test("the files of an agent say what it is before a turn chose its dynamic parts", () => {
  const { manifest, resolve } = registry.get("tenant");

  expect(resolve).toBeTypeOf("function");
  expect(manifest.model).toBe("(dynamic)");
  expect(manifest.instructions).toContain("You help the tenants of a building.\n\nAnswer in one sentence.");
  expect(manifest.instructions).toContain("- house-rules: Use for the rules of the house.");
  expect(manifest.instructions).not.toContain("playbook");
  expect(manifest.tools.map((tool) => tool.name)).toEqual(["load_skill"]);
});

test("each session gets the instructions, the skill, and the tool of its own tenant", async () => {
  const outputs = await turn("acme", "hello");
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });

  const call = mock.model.doStreamCalls.at(-1);
  expect(systemOf(call)).toContain(
    "You help the tenants of a building.\n\nTenant: acme. Model: mock. Messages: 1. Sender: nobody.\n\nAnswer in one sentence."
  );
  expect(systemOf(call)).toContain("- house-rules: Use for the rules of the house.");
  expect(systemOf(call)).toContain("- playbook: Use for the standard playbook of acme.");
  expect(toolsOf(call)).toEqual(["load_skill", "read_record"]);
  expect(call?.tools?.find((tool) => tool.name === "read_record")).toMatchObject({
    description: "Read a record of acme.",
  });

  await turn("globex", "hello");
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toContain("Tenant: globex. Model: mock. Messages: 1.");
  expect(systemOf(mock.model.doStreamCalls.at(-1))).not.toContain("acme");
});

test("a dynamic tool and a dynamic skill run as the ones that the model was offered", async () => {
  const record = await turn("acme", 'call read_record {"id":"7"}');
  expect(record.find((output) => output.type === "tool.result")).toMatchObject({
    tool: "read_record",
    output: { id: "7", tenant: "acme", session: "teve:tenant:acme" },
  });

  const skill = await turn("acme", 'call load_skill {"name":"playbook"}');
  expect(skill.find((output) => output.type === "tool.result")).toMatchObject({
    output: "The standard playbook of acme.",
  });
  const rules = await turn("acme", 'call load_skill {"name":"house-rules"}');
  expect(rules.find((output) => output.type === "tool.result")).toMatchObject({ output: "No noise after ten." });
});

test("the model of a turn comes from the session", async () => {
  const before = mock.vip.doStreamCalls.length;
  await turn("vip-initech", "hello");

  expect(mock.vip.doStreamCalls).toHaveLength(before + 1);
  const system = systemOf(mock.vip.doStreamCalls.at(-1));
  expect(system).toContain("Tenant: vip-initech. Model: mock-vip.");
  expect(system).toContain("- playbook: Use for the gold playbook of vip-initech.");
});

test("a function knows who sent the message of its turn", async () => {
  await turn("shared", "hello", "tenant", "alice");
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toContain("Messages: 1. Sender: alice.");

  await turn("shared", "hello again", "tenant", "bob");
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toContain("Messages: 3. Sender: bob.");
});

test("a function that returns null leaves its definition out", async () => {
  await turn("quiet", "hello");

  const call = mock.model.doStreamCalls.at(-1);
  expect(systemOf(call)).toContain("You help the tenants of a building.\n\nAnswer in one sentence.");
  expect(systemOf(call)).not.toContain("Tenant:");
  expect(toolsOf(call)).toEqual(["load_skill"]);
});

test("a memo runs once for its key, and the functions run once for a turn", async () => {
  await turn("memo", "one");
  await turn("memo", 'call load_skill {"name":"playbook"}');
  await turn("memo", "three");

  expect(runs()["session:memo"]).toBe(1);
  expect(runs()["turn:memo"]).toBe(3);

  expect(await registry.load()).toEqual([]);
  await turn("memo", "four");
  expect(runs()["session:memo"]).toBe(2);
});

test("a dynamic function that throws fails the turn, and the session stays open", async () => {
  const failed = await turn("unknown", "hello", "broken");
  expect(failed.at(-1)).toEqual({ type: "turn.error", message: "No tenant has this name." });

  const served = await turn("acme", "hello", "broken");
  expect(served.at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toBe("You serve acme.");
});

test("explicit turn cadence records selection, session identity and JSON memos", async () => {
  await turn("durable", "one", "durable", "alice");
  expect(systemOf(mock.vip.doStreamCalls.at(-1))).toBe("alice alice unknown running 0 mock-vip 1 1");
  expect(mock.vip.doStreamCalls.at(-1)).toMatchObject({
    maxOutputTokens: 45,
    reasoning: "low",
    providerOptions: { mock: { base: true, selected: true } },
  });

  expect(await registry.load()).toEqual([]);
  await turn("durable", "two", "durable", "bob");
  expect(systemOf(mock.vip.doStreamCalls.at(-1))).toBe("alice bob unknown running 0 mock-vip 3 1");
});

test("a dynamic selection rejects nonpositive token limits", async () => {
  const failed = await turn("invalid", "hello", "durable");
  expect(failed.at(-1)).toEqual({
    type: "turn.error",
    message: expect.stringContaining('positive integer for "maxOutputTokens"'),
  });
});

test("a cold worker restores the offered tool and checks it before validating input", async () => {
  const otherRoot = copyFixture("dynamic");
  const other = new AgentRegistry(otherRoot);
  const state = globalThis as { durableLookup?: string; durableMemoKey?: string; durableSchema?: boolean; durableSkill?: string };
  const frame: DynamicFrame = {
    turn: { id: "turn", auth: null, now: 1 },
    identity: { current: null, initiator: null },
    input: [], messages: [], stepNumber: 0,
  };
  let recorded: AgentManifest | undefined;
  let failLookup = false;
  const queried: string[] = [];
  const env = new MockActivityEnvironment({
    workflowExecution: { workflowId: "teve:durable:cold", runId: "run" },
  }, {
    logger: new DefaultLogger("ERROR"),
    client: { withAbortSignal: (_signal: AbortSignal, run: () => unknown) => run(), workflow: { getHandle: () => ({
      query: async (_name: string, _snapshot: string, part: string, cursor?: DynamicPageCursor) => {
        queried.push(part);
        if (part === "frame") return frame;
        if (part === "messages") return dynamicPage(frame.messages, cursor);
        if (part === "offered") {
          if (failLookup) throw new Error("workflow query timed out");
          return recorded;
        }
        return undefined;
      },
    }) } } as unknown as Client,
  });
  try {
    expect(await other.load()).toEqual([]);
    const hot = createActivities(registry);
    const cold = createActivities(other);
    recorded = await env.run(hot.loadAgent, "durable", frame.turn, "snapshot") as AgentManifest;
    const declared = recorded.tools.find((tool) => tool.name === "lookup");
    expect(declared?.offering?.source).toContain("tools/lookup.ts");
    expect(recorded.compaction?.contextWindow).toBe(50_000);
    const request = {
      agent: "durable", tool: "lookup", callId: "call", input: {}, turn: frame.turn,
      offering: declared?.offering, outputMode: declared?.outputMode,
    };
    state.durableLookup = "new ambient value";
    expect(await env.run(cold.runTool, request)).toEqual({
      clientOutput: "original", modelOutput: { type: "text", value: "original" },
    });
    expect(queried).toContain("offered");
    failLookup = true;
    await expect(env.run(cold.runTool, request)).rejects.toThrow(/Could not read.*workflow query timed out/);
    await expect(env.run(cold.runTool, request)).rejects.not.toMatchObject({ nonRetryable: true });
    failLookup = false;

    const skill = {
      ...request, tool: "load_skill", input: { name: "runbook" }, outputMode: undefined,
      offering: recorded.tools.find(({ name }) => name === "load_skill")?.offering,
    };
    expect(await env.run(cold.runTool, skill)).toBe("Original runbook.");
    state.durableSkill = "Changed content with the same declaration.";
    await expect(env.run(cold.runTool, skill)).rejects.toMatchObject({ type: "ToolOfferingChanged", nonRetryable: true });

    state.durableSchema = true;
    await expect(env.run(cold.runTool, request)).rejects.toMatchObject({ type: "ToolOfferingChanged", nonRetryable: true });
    delete state.durableSchema;
    state.durableMemoKey = "new key";
    await expect(env.run(cold.runTool, request)).rejects.toMatchObject({ type: "ToolOfferingChanged", nonRetryable: true });

    delete state.durableMemoKey;
    const config = `${otherRoot}/agents/durable/agent.ts`;
    writeFileSync(config, readFileSync(config, "utf8").replace("dynamicDefinitions:", "maxSteps: 19, dynamicDefinitions:"));
    expect(await other.load()).toEqual([]);
    expect(await env.run(cold.runTool, request)).toEqual({
      clientOutput: "original", modelOutput: { type: "text", value: "original" },
    });
  } finally {
    delete state.durableLookup;
    delete state.durableMemoKey;
    delete state.durableSchema;
    delete state.durableSkill;
    rmSync(otherRoot, { recursive: true, force: true });
  }
});

test("both dynamic cadences use the registry's public resolution path for aliases", async () => {
  for (const cadence of ["turn", "step"]) {
    const east = `${cadence}-east`;
    const west = `${cadence}-west`;
    expect((await turn("alias", "say hello", east)).at(-1)).toEqual({ type: "turn.end", text: "hello" });
    const provider = cadence === "turn" ? mock.vip : mock.model;
    expect(systemOf(provider.doStreamCalls.at(-1))).toBe(`Delivered to ${east}`);
    expect((await turn("alias", "say hello", west)).at(-1)).toEqual({
      type: "turn.error",
      message: expect.stringContaining(`get("${west}") returned an agent named "${west}"`),
    });
  }
});

test("an in-flight step uses the new revision and only refuses the changed tool", async () => {
  const outputs = await turn("during-deploy", "go", "revision");
  expect(outputs.find((event) => event.type === "tool.result" && event.tool === "stable"))
    .toMatchObject({ output: "stable result" });
  expect(outputs.find((event) => event.type === "tool.error" && event.tool === "changed"))
    .toMatchObject({ message: expect.stringContaining('The tool "changed" changed since it was offered') });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "used the new revision" });
  expect(revisionModel.doStreamCalls.map(systemOf)).toEqual(["Memo: old", "Memo: new"]);
});

test("transient opening and step callback failures retry on the same turn", async () => {
  const state = globalThis as { retryLoadAttempts?: number; retryPrepareAttempts?: number; retryStopAttempts?: number };
  expect((await turn("retry-load", "say opened", "durable")).at(-1)).toEqual({ type: "turn.end", text: "opened" });
  expect((await turn("retry-hooks", "retry hooks", "hooks")).at(-1)).toEqual({ type: "turn.end", text: "finished" });
  expect(state.retryLoadAttempts).toBe(2);
  expect(state.retryPrepareAttempts).toBe(2);
  expect(state.retryStopAttempts).toBe(2);
});

test("a steer and parallel results change the next step's model, schema and tool list", async () => {
  const ref = { agent: "stepped", session: "stepped" };
  const auth = (principalId: string) => ({ principalId, principalType: "user", authenticator: "test", attributes: {} });
  const outputs: SessionOutput[] = [];
  let steer: ReturnType<typeof turn> | undefined;
  for await (const output of sendMessage(client, { ...ref, text: "start", auth: auth("alice") })) {
    outputs.push(output);
    if (output.type === "tool.call" && output.tool === "sleep") {
      steer = turn(ref.session, "steer-to-vip", ref.agent, "bob");
    }
  }
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "settled" });
  expect((await steer)?.at(-1)).toEqual(outputs.at(-1));
  expect(stepFirst.doStreamCalls).toHaveLength(1);
  expect(stepVip.doStreamCalls).toHaveLength(2);
  const first = stepFirst.doStreamCalls[0];
  const second = stepVip.doStreamCalls[0];
  expect(systemOf(first)).toBe("step 0, alice, alice");
  expect(systemOf(second)).toBe("step 1, alice, bob");
  expect(toolsOf(first)).toEqual(["change", "sleep", "withdrawn"]);
  expect(toolsOf(second)).toEqual(["change", "introduced", "sleep"]);
  expect(first?.tools?.find((tool) => tool.name === "change")).toMatchObject({
    inputSchema: { properties: { one: { type: "string" } } },
  });
  expect(second?.tools?.find((tool) => tool.name === "change")).toMatchObject({
    inputSchema: { properties: { two: { type: "string" } } },
  });
  expect(outputs.filter((event) => event.type === "tool.result")).toEqual(expect.arrayContaining([
    expect.objectContaining({ tool: "change", output: { value: "first result", input: { one: "first input" } } }),
    expect.objectContaining({ tool: "withdrawn", output: "old tool" }),
    expect.objectContaining({ tool: "sleep", output: { interrupted: true } }),
    expect.objectContaining({ tool: "change", output: { value: "second result", input: { two: "second input" } } }),
    expect.objectContaining({ tool: "introduced", output: "new tool" }),
  ]));
  expect(first?.reasoning).toBe("low");
  expect(second?.reasoning).toBeUndefined();
  expect(second?.maxOutputTokens).toBe(53);
  expect(JSON.stringify(first?.prompt)).toContain("cacheControl");
  expect(JSON.stringify(second?.prompt)).not.toContain("cacheControl");
});

const activityNames = async (ref: { agent: string; session: string }) => {
  const history = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
  return (history.events ?? []).flatMap(({ activityTaskScheduledEventAttributes: scheduled }) =>
    scheduled?.activityType?.name ? [scheduled.activityType.name] : []);
};

test("prepareStep filters before cache marking and appends one request's text", async () => {
  const ref = { agent: "hooks", session: "shape" };
  const before = hookModel.doStreamCalls.length;
  expect((await turn(ref.session, "shape", ref.agent)).at(-1)).toEqual({ type: "turn.end", text: "finished" });
  const [first, second] = hookModel.doStreamCalls.slice(before);
  expect(toolsOf(first)).toEqual(["echo"]);
  expect(JSON.stringify(first?.tools)).toContain("cacheControl");
  expect(first?.toolChoice).toEqual({ type: "tool", toolName: "echo" });
  expect(JSON.stringify(first?.prompt)).toContain("ephemeral context");
  expect(toolsOf(second)).toEqual([]);
  expect(second?.toolChoice).toEqual({ type: "none" });
  expect(JSON.stringify(second?.prompt)).not.toContain("ephemeral context");
  expect(JSON.stringify(await getMessages(client, ref))).not.toContain("ephemeral context");
  const activities = await activityNames(ref);
  expect(activities.filter((name) => name === "resolveModelStep")).toHaveLength(2);
  expect(activities.filter((name) => name === "stopModelStep")).toHaveLength(1);
});

test.each([
  ["text-only", ["echo", "unused"]],
  ["text-subset", ["echo"]],
] as const)("prepareStep keeps the selected schemas after a tool result in %s", async (session, names) => {
  const before = hookModel.doStreamCalls.length;
  expect((await turn(session, "shape", "hooks")).at(-1)).toEqual({ type: "turn.end", text: "finished" });
  const second = hookModel.doStreamCalls[before + 1];
  expect(JSON.stringify(second?.prompt)).toContain('"toolName":"echo"');
  expect(second?.toolChoice).toEqual({ type: "none" });
  expect(toolsOf(second)).toEqual(names);
  expect(JSON.stringify(second?.tools)).toContain("cacheControl");
});

test("a model cannot execute a tool on a text-only step", async () => {
  const output = await turn("text-blocked", "hard cap", "hooks");
  expect(output.filter((item) => item.type === "tool.call").map((item) => item.callId)).toEqual(["hook-first"]);
});

test("stopWhen reads a completed result and the hard cap wins at the next boundary", async () => {
  const stop = { agent: "hooks", session: "early" };
  expect((await turn(stop.session, "stop early", stop.agent)).at(-1)).toEqual({
    type: "turn.end", text: "This is enough text to settle the turn.",
  });
  expect((await activityNames(stop)).filter((name) => name === "stopModelStep")).toHaveLength(1);

  const cap = { agent: "hooks", session: "hard-cap" };
  await turn(cap.session, "hard cap", cap.agent);
  const activities = await activityNames(cap);
  expect(activities.filter((name) => name === "resolveModelStep")).toHaveLength(2);
  expect(activities.filter((name) => name === "stopModelStep")).toHaveLength(1);
});

test("invalid preparation and failed step callbacks fail the turn", async () => {
  for (const [session, text, message] of [
    ["bad-tool", "invalid tool", "must name an active tool"],
    ["broken-prep", "prep error", "Preparation stopped."],
    ["broken-stop", "broken stop", "Stopping failed."],
  ]) {
    expect((await turn(session!, text!, "hooks")).at(-1)).toEqual({
      type: "turn.error", message: expect.stringContaining(message!),
    });
  }

  const structured = [];
  for await (const event of sendMessage(client, {
    agent: "hooks", session: "structured", text: "structured",
    outputSchema: { type: "object", properties: {} },
  })) structured.push(event);
  expect(structured.at(-1)).toEqual({
    type: "turn.error", message: expect.stringContaining("cannot disable the reply tool"),
  });
});

test("cancelling a turn aborts its preparation activity", async () => {
  const state = globalThis as { prepState?: string };
  const ref = { agent: "hooks", session: "cancel-prep" };
  const before = hookModel.doStreamCalls.length;
  const outputs = turn(ref.session, "prepare slowly", ref.agent);
  await expect.poll(() => state.prepState).toBe("waiting");
  await cancelTurn(client, ref);
  expect((await outputs).at(-1)).toMatchObject({ type: "turn.cancelled" });
  await expect.poll(() => state.prepState, { timeout: 10_000 }).toBe("cancelled");
  expect(hookModel.doStreamCalls).toHaveLength(before);
  delete state.prepState;
});

test("legacy, explicit turn, and static step agents schedule no step resolution", async () => {
  for (const agent of ["tenant", "durable", "static-step"]) {
    const ref = { agent, session: "activity-fast-path" };
    expect((await turn(ref.session, "hello", agent)).at(-1)).toMatchObject({ type: "turn.end" });
    const activities = await activityNames(ref);
    expect(activities.filter((name) => name === "loadAgent")).toHaveLength(1);
    expect(activities).not.toContain("resolveModelStep");
    expect(activities).not.toContain("stopModelStep");
  }
});

test("a tool offered by a step snapshot shows its start label when the call is requested", async () => {
  const outputs = await turn("start-label", 'call labeled {"project":"Atlas"}', "static-step");
  expect(outputs.find((event) => event.type === "call.requested")).toMatchObject({
    capability: { name: "labeled", label: "Building Atlas" },
  });
  expect(outputs.find((event) => event.type === "tool.result")).toMatchObject({ output: { project: "Atlas" } });
});

const settledTurns = (ref: { agent: string; session: string }) =>
  (globalThis as { endsTurnSettled?: Record<string, unknown[]> }).endsTurnSettled?.[sessionWorkflowId(ref)];

test("an endsTurn tool ends the turn after its step with no reply, and the static agent runs the deployed tool", async () => {
  const ref = { agent: "ends-turn", session: "deploy" };
  expect(registry.get(ref.agent).dynamic).toBeUndefined();
  const before = endsTurnModel.doStreamCalls.length;
  const outputs = await turn(ref.session, "deploy then ask", ref.agent);
  const results = outputs.filter((event) => event.type === "tool.result");
  expect(results).toHaveLength(2);
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ tool: "changed", output: "new result" }),
    expect.objectContaining({ tool: "ask_user", output: { asked: "Which repo?" } }),
  ]));
  expect(outputs.filter((event) => event.type === "tool.error")).toEqual([]);
  expect(outputs.filter((event) => event.type === "text.delta").map((event) => event.text).join("")).toBe("One question first.");
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });
  const calls = endsTurnModel.doStreamCalls.slice(before);
  expect(calls).toHaveLength(1);
  const offered = Object.fromEntries((calls[0]?.tools ?? []).map(({ name, ...tool }) => [name, tool]));
  expect(offered.ask_user).toEqual({
    ...offered.ask_plain,
    description: expect.stringMatching(/^Ask the person one question\.\n\nCalling this tool ends your turn once it succeeds/),
  });
  const activities = await activityNames(ref);
  expect(activities).not.toContain("resolveModelStep");
  expect(activities).not.toContain("stopModelStep");
  await expect.poll(() => settledTurns(ref), { timeout: 15_000 }).toEqual([
    { outcome: "completed", reply: [], tools: expect.arrayContaining(["changed", "ask_user"]) },
  ]);
});

test("a deferred endsTurn tool stops only after success", async () => {
  const before = endsTurnModel.doStreamCalls.length;
  const outputs = await turn("deferred-ask", "ask deferred", "ends-turn");
  expect(outputs).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "ask_later", output: { asked: "Which repo?" } }));
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });
  expect(endsTurnModel.doStreamCalls.length - before).toBe(1);
  const failed = await turn("bad-deferred-ask", "ask deferred badly", "ends-turn");
  expect(failed.at(-1)).toEqual({ type: "turn.end", text: "I could not ask." });
});

test.each([
  ["direct", "stop", true],
  ["direct", "continue", false],
  ["direct", "reject", false],
  ["deferred", "stop", true],
  ["deferred", "continue", false],
  ["deferred", "fail", false],
] as const)("conditional endsTurn uses the successful raw result once for %s %s", async (route, choice, stop) => {
  const state = globalThis as { decisionLog?: string[] };
  state.decisionLog = [];
  const before = endsTurnModel.doStreamCalls.length;
  const outputs = await turn(`conditional-${route}-${choice}`, `conditional ${route} ${choice}`, "ends-turn");
  expect(state.decisionLog).toEqual(choice === "fail" ? ["execute"] : ["execute", choice]);
  delete state.decisionLog;
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: stop ? "" : "continued after the call" });
  const calls = endsTurnModel.doStreamCalls.slice(before);
  expect(calls).toHaveLength(stop ? 1 : 2);
  if (choice === "fail") {
    expect(outputs).toContainEqual(expect.objectContaining({ type: "tool.error", tool: "decide_later" }));
  } else {
    expect(outputs).toContainEqual(expect.objectContaining({ type: "tool.result", output: { choice, endsTurn: true } }));
    if (!stop && route === "direct") expect(JSON.stringify(calls[1]?.prompt.at(-1))).toContain("projected");
  }
});

test("a failed endsTurn call leaves the turn running", async () => {
  const before = endsTurnModel.doStreamCalls.length;
  const outputs = await turn("bad-ask", "ask badly", "ends-turn");
  expect(outputs.find((event) => event.type === "tool.error" && event.tool === "ask_user"))
    .toMatchObject({ message: expect.stringContaining("Write the question.") });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "I could not ask." });
  expect(endsTurnModel.doStreamCalls.length - before).toBe(2);
});

test("a structured turn that an endsTurn call ends without its answer fails", async () => {
  const before = endsTurnModel.doStreamCalls.length;
  const outputs: SessionOutput[] = [];
  for await (const event of sendMessage(client, {
    agent: "ends-turn", session: "structured-ask", text: "ask for data", outputSchema: { type: "object", properties: {} },
  })) outputs.push(event);
  expect(outputs.at(-1)).toEqual({
    type: "turn.error", code: "OUTPUT_SCHEMA_NOT_FULFILLED",
    message: "The agent could not produce a result matching the requested schema.",
  });
  expect(endsTurnModel.doStreamCalls.length - before).toBe(1);
});

test("a message that steers the step of an endsTurn call starts the next turn", async () => {
  const ref = { agent: "ends-turn", session: "steered" };
  const before = endsTurnModel.doStreamCalls.length;
  const outputs: SessionOutput[] = [];
  let steer: ReturnType<typeof turn> | undefined;
  for await (const output of sendMessage(client, { ...ref, text: "ask while steered" })) {
    outputs.push(output);
    if (output.type === "tool.call" && output.tool === "sleep") steer = turn(ref.session, "use the api repo", ref.agent);
  }
  expect(outputs.find((event) => event.type === "tool.result" && event.tool === "sleep"))
    .toMatchObject({ output: { interrupted: true } });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "" });
  expect((await steer)?.at(-1)).toEqual({ type: "turn.end", text: "Using the api repo." });
  const calls = endsTurnModel.doStreamCalls.slice(before);
  expect(calls).toHaveLength(2);
  expect(calls[1]?.prompt.at(-2)).toMatchObject({ role: "tool" });
  expect(JSON.stringify(calls[1]?.prompt.at(-1))).toContain("use the api repo");
});

test("durable memos canonicalize keys, reject invalid JSON, and limit each value and bank", async () => {
  const signal = new AbortController().signal;
  const first = dynamicMemos("session", "rev", undefined, signal);
  const memo = first.memo("file");
  expect(await memo({ b: 2, a: 1 }, () => "remembered")).toBe("remembered");
  await expect(memo({ a: 1, b: 2 }, () => "ignored")).rejects.toThrow(/twice/);

  const next = dynamicMemos("session", "rev", first.finish(), signal);
  expect(await next.memo("file")({ a: 1, b: 2 }, () => "wrong")).toBe("remembered");
  expect(await next.memo("other file")({ a: 1, b: 2 }, () => "different source")).toBe("different source");
  const newest = dynamicMemos("session", "new revision", next.finish(), signal);
  expect(await newest.memo("file")({ a: 1, b: 2 }, () => "new value")).toBe("new value");
  await expect(newest.memo("date")("key", () => new Date())).rejects.toThrow(/plain JSON/);
  await expect(newest.memo("large")("key", () => "x".repeat(128 * 1024))).rejects.toThrow(/128 KiB/);
  const large = newest.memo("many");
  await large(1, () => "x".repeat(100 * 1024));
  await large(2, () => "x".repeat(100 * 1024));
  await expect(large(3, () => "x".repeat(100 * 1024))).rejects.toThrow(/256 KiB/);
});

test("a step with the same settings and declarations records an empty delta", () => {
  const manifest: AgentManifest = {
    name: "static", model: "mock", instructions: "Answer.", maxSteps: 2, sessionTimeout: "1 day",
    dynamicDefinitions: { version: 1, cadence: "step", revision: "revision" },
    tools: [{
      name: "echo", description: "Echo.", inputSchema: {}, retries: 0, timeout: "1 minute",
      offering: { source: "echo.ts", toolName: "echo", revision: "revision", snapshotId: "one", version: "same" },
    }],
  };
  const next = applyStepDelta(manifest, "two", {});
  expect(next.tools[0]?.offering?.snapshotId).toBe("two");
  expect(stepDelta(manifest, next)).toEqual({});
});

test("a large recorded opening manifest still allows its tools to run", async () => {
  const outputs = await turn("manifest", "call echo {}", "caps");
  expect(outputs.find((event) => event.type === "tool.result")).toMatchObject({ tool: "echo", output: "saved" });
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end" });
});

test("a large frozen conversation works across turns", async () => {
  const before = mock.model.doStreamCalls.length;
  const context = ["y".repeat(1100 * 1024) + "end of context"];
  const outputs = [];
  for await (const event of sendMessage(client, { agent: "caps", session: "prompt", text: "say first", context })) {
    outputs.push(event);
  }
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "first" });
  expect((await turn("prompt", "say second", "caps")).at(-1)).toEqual({ type: "turn.end", text: "second" });
  const calls = mock.model.doStreamCalls.slice(before);
  expect(calls).toHaveLength(2);
  expect(calls.map((call) => systemOf(call).startsWith("Saw complete context."))).toEqual([true, true]);
});

test("repeated large model requests do not consume the dynamic turn budget", async () => {
  const outputs = [];
  for await (const event of sendMessage(client, {
    agent: "budget", session: "long-turn", text: "go", context: ["x".repeat(300 * 1024)],
  })) outputs.push(event);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "finished all steps" });
  expect(budgetModel.doStreamCalls).toHaveLength(15);
  expect(outputs.filter(({ type }) => type === "tool.result")).toHaveLength(14);
});

test("continued memo state is trimmed from oldest to newest", () => {
  const bank = {
    revision: "revision",
    entries: { oldest: "á".repeat(400 * 1024), newer: "b".repeat(300 * 1024), newest: "c".repeat(600 * 1024) },
  };
  expect(carriedDynamicMemos(bank)).toEqual({
    revision: bank.revision, entries: { newer: bank.entries.newer, newest: bank.entries.newest },
  });
  expect(carriedDynamicMemos({ revision: "x".repeat(2 * DYNAMIC_FRAME_BYTES), entries: {} })).toBeUndefined();
});

test("snapshot pages preserve large individual entries and Unicode across page boundaries", () => {
  const items = [{ content: '🙂"\n'.repeat(300 * 1024) }, { text: "last step" }];
  const chunks = [];
  let cursor: DynamicPageCursor | undefined;
  do {
    const page = dynamicPage(items, cursor);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(DYNAMIC_FRAME_BYTES);
    chunks.push(page.json);
    cursor = page.next;
  } while (cursor !== undefined);
  expect(chunks.length).toBeGreaterThan(1);
  expect(JSON.parse(`[${chunks.join("")}]`)).toEqual(items);
});

test("step definitions see recalled memory and the accepted answer to a question", async () => {
  const ask = { question: "Which color?", options: [{ label: "Red", description: "Warm." }, { label: "Blue", description: "Cool." }] };
  const opening = await turn("question", `call ask_question ${JSON.stringify(ask)}`, "memory-step", "alice");
  expect(opening.at(-1)).toMatchObject({ type: "question.asked" });
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toBe("Step 0, sender alice. Recall true. Answer false.");
  const answer = await turn("question", "Blue", "memory-step", "bob");
  expect(answer.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Blue") });
  expect(systemOf(mock.model.doStreamCalls.at(-1))).toBe("Step 1, sender bob. Recall true. Answer true.");
});

test("a step rejects a dynamic tool that collides with a scoped memory tool", async () => {
  const before = mock.model.doStreamCalls.length;
  expect((await turn("collision", "hello", "memory-step")).at(-1)).toEqual({
    type: "turn.error", message: expect.stringContaining('already has a tool of that name'),
  });
  expect(mock.model.doStreamCalls).toHaveLength(before);
});

test("delivery accepted during evaluation belongs to the following step", async () => {
  const ref = { agent: "stepped", session: "frozen" };
  const auth = (principalId: string) => ({ principalId, principalType: "user", authenticator: "test", attributes: {} });
  const state = globalThis as { releaseFrozenStep?: () => void };
  const before = stepVip.doStreamCalls.length;
  let second: ReturnType<typeof turn> | undefined;
  const first = (async () => {
    const outputs = [];
    for await (const event of sendMessage(client, { ...ref, text: "start", auth: auth("alice") })) {
      if (event.type === "tool.call" && event.tool === "sleep") second = turn(ref.session, "steer-to-vip", ref.agent, "bob");
      outputs.push(event);
    }
    return outputs;
  })();
  try {
    await expect.poll(() => state.releaseFrozenStep, { timeout: 10_000 }).toBeTypeOf("function");
    const late = await client.workflow.getHandle(sessionWorkflowId(ref)).startUpdate<TurnOutcome, [
      { id: string; text: string; auth: ReturnType<typeof auth> },
    ]>(MESSAGE_UPDATE, {
      args: [{ id: "late-step-steer", text: "later steering", auth: auth("charlie") }],
      waitForStage: WorkflowUpdateStage.ACCEPTED,
    });
    state.releaseFrozenStep?.();
    expect((await first).at(-1)).toEqual({ type: "turn.end", text: "settled" });
    expect((await second)?.at(-1)).toEqual({ type: "turn.end", text: "settled" });
    expect(await late.result()).toEqual({ type: "reply", text: "settled" });
    expect(stepVip.doStreamCalls.slice(before).map(systemOf)).toEqual([
      "step 1, alice, bob, late steer false",
      "step 2, alice, charlie, late steer true",
    ]);
  } finally {
    state.releaseFrozenStep?.();
    delete state.releaseFrozenStep;
  }
});

test("structured and delegated turns skip the custom stopping callback", async () => {
  const structured = { agent: "hooks", session: "structured-proof" };
  const outputs = [];
  for await (const event of sendMessage(client, {
    ...structured, text: "structured proof",
    outputSchema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
  })) outputs.push(event);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "", data: { status: "ok" } });
  expect(await activityNames(structured)).not.toContain("stopModelStep");

  const delegated = { agent: "hooks", session: "delegated-proof" };
  const delegatedOutputs = [];
  for await (const event of sendMessage(client, {
    ...delegated, text: "stop early",
    replyTo: { agent: "static-step", session: "delegated-recipient" },
  })) delegatedOutputs.push(event);
  expect(delegatedOutputs.at(-1)).toEqual({ type: "turn.end", text: "finished" });
  expect(await activityNames(delegated)).not.toContain("stopModelStep");
});

test("compaction uses the selected step window and the summary model's own settings", async () => {
  const prior = Array.from({ length: 10 }, (_, index) => [
    { role: "user" as const, text: `Question ${index}: ${"alpha ".repeat(80)}` },
    { role: "assistant" as const, text: `Answer ${index}: ${"beta ".repeat(80)}` },
  ]).flat();
  const ref = { agent: "windowed", session: "small-selected-window" };
  const before = mock.vip.doGenerateCalls.length;
  const handle = await client.workflow.start(SESSION_WORKFLOW, {
    workflowId: sessionWorkflowId(ref), taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
  });
  expect(await handle.executeUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
    args: [{ id: "window-test", text: "say settled", history: prior }],
  })).toEqual({ type: "reply", text: "settled" });
  expect(JSON.stringify(await getMessages(client, ref))).toContain("SUMMARY ");
  expect(mock.vip.doGenerateCalls).toHaveLength(before + 1);
  const summary = mock.vip.doGenerateCalls.at(-1);
  expect(summary?.providerOptions).toEqual({ mock: { base: true } });
  expect(summary?.maxOutputTokens).toBeUndefined();
  expect(mock.model.doStreamCalls.at(-1)).toMatchObject({
    maxOutputTokens: 31, providerOptions: { mock: { base: true, selected: true } },
  });
  expect((await activityNames(ref)).filter((name) => name === "resolveModelStep")).toHaveLength(1);
});

test("deferred authored tools are discoverable via teve__search and callable via teve__tool across static and dynamic agents", async () => {
  const deferredRoot = copyFixture("dynamic");
  const dir = path.join(deferredRoot, "agents", "catalog-agent");
  mkdirSync(path.join(dir, "tools"), { recursive: true });
  writeFileSync(path.join(dir, "instructions.md"), "You can search deferred tools.");
  writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock" };');
  writeFileSync(
    path.join(dir, "tools", "ops__restart.ts"),
    `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Restart a named backend service.",
  deferred: true,
  inputSchema: { type: "object", properties: { service: { type: "string" } }, required: ["service"] },
  execute: ({ service }) => ({ service, ok: true }),
  toModelOutput: (output) => ({ type: "text", value: "Restarted " + (output as { service: string }).service }),
});`
  );
  writeFileSync(
    path.join(dir, "tools", "tenant_export.ts"),
    `import { defineDynamic, defineTool } from "@nautilusengineering/teve";
export default defineDynamic((ctx) => defineTool({
  description: "Export data for tenant " + ctx.session.name + ".",
  deferred: true,
  inputSchema: { type: "object", properties: { format: { type: "string" } } },
  execute: ({ format }) => ({ tenant: ctx.session.name, format: format ?? "csv" }),
}));`
  );

  const deferredRegistry = new AgentRegistry(deferredRoot);
  expect(await deferredRegistry.load()).toEqual([]);
  const deferredWorker = await createTeveWorker({
    root: deferredRoot,
    registry: deferredRegistry,
    connection: environment.nativeConnection,
    provider: mock.provider,
    taskQueue: "teve-deferred-tools",
  });
  const deferredRunning = deferredWorker.run();
  try {
    const run = async (session: string, text: string) => {
      const outputs: SessionOutput[] = [];
      for await (const output of sendMessage(client, {
        agent: "catalog-agent",
        session,
        taskQueue: "teve-deferred-tools",
        text,
      })) outputs.push(output);
      return outputs;
    };

    const searched = await run("acme", 'call teve__search {"query":"export"}');
    const searchResult = searched.find((output) => output.type === "tool.result");
    expect(JSON.stringify(searchResult?.output)).toContain("tenant_export");
    expect(JSON.stringify(searchResult?.output)).toContain("Export data for tenant acme");

    const callModel = mock.model.doStreamCalls.at(-1);
    expect(toolsOf(callModel)).toEqual(["teve__search", "teve__tool"]);
    expect(systemOf(callModel)).toContain("## More tools");
    expect(systemOf(callModel)).toContain("- ops__");

    const calledDynamic = await run("acme", 'call teve__tool {"name":"tenant_export","input":{"format":"json"}}');
    expect(calledDynamic.find((output) => output.type === "tool.result")).toMatchObject({
      tool: "tenant_export",
      output: { tenant: "acme", format: "json" },
    });

    const calledStatic = await run("acme", 'call teve__tool {"name":"ops__restart","input":{"service":"billing"}}');
    expect(calledStatic.find((output) => output.type === "tool.result")).toMatchObject({
      tool: "ops__restart",
      output: { service: "billing", ok: true },
    });
    expect(calledStatic.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Restarted billing") });
    const history = await getMessages(client, { agent: "catalog-agent", session: "acme" });
    expect(JSON.stringify(history)).toContain('"toolName":"teve__tool"');
  } finally {
    deferredWorker.shutdown();
    await deferredRunning;
    rmSync(deferredRoot, { recursive: true, force: true });
  }
});

test("dynamic model resolver supplies per-model modelOptions without requiring dynamicDefinitions", async () => {
  const modelRoot = copyFixture("dynamic");
  const dir = path.join(modelRoot, "agents", "model-router");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "instructions.md"), "Route models dynamically.");
  writeFileSync(
    path.join(dir, "agent.ts"),
    `import { defineAgent, defineDynamic } from "@nautilusengineering/teve";
export default defineAgent({
  model: defineDynamic((ctx) => {
    if (ctx.session.name === "fast") {
      return {
        model: "claude-fast",
        maxOutputTokens: 256,
        modelOptions: {
          promptCache: { anthropic: { ttl: "1h" } },
          providerOptions: { anthropic: { speed: "fast" } },
        },
      };
    }
    return {
      model: "openai-alt",
      reasoning: "high",
      modelOptions: {
        providerOptions: { openai: { reasoningEffort: "high" } },
      },
    };
  }),
});`
  );

  const routerMock = createMockProvider({
    "claude-fast": { provider: "anthropic.messages" },
    "openai-alt": { provider: "openai.responses" },
  });
  const routerRegistry = new AgentRegistry(modelRoot);
  expect(await routerRegistry.load()).toEqual([]);
  const routerWorker = await createTeveWorker({
    root: modelRoot,
    registry: routerRegistry,
    connection: environment.nativeConnection,
    provider: routerMock.provider,
    taskQueue: "teve-model-router",
  });
  const routerRunning = routerWorker.run();
  try {
    for await (const _ of sendMessage(client, {
      agent: "model-router",
      session: "fast",
      taskQueue: "teve-model-router",
      text: "say fast reply",
    })) {}
    const fastCall = routerMock.models["claude-fast"]!.doStreamCalls.at(-1)!;
    expect(fastCall.maxOutputTokens).toBe(256);
    expect(fastCall.providerOptions).toEqual({ anthropic: { speed: "fast" } });
    expect(fastCall.prompt[0]).toMatchObject({
      role: "system",
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } } },
    });

    for await (const _ of sendMessage(client, {
      agent: "model-router",
      session: "alt",
      taskQueue: "teve-model-router",
      text: "say alt reply",
    })) {}
    const altCall = routerMock.models["openai-alt"]!.doStreamCalls.at(-1)!;
    expect(altCall.providerOptions).toEqual({ openai: { reasoningEffort: "high" } });
    expect(altCall.prompt[0]?.providerOptions).toBeUndefined();
  } finally {
    routerWorker.shutdown();
    await routerRunning;
    rmSync(modelRoot, { recursive: true, force: true });
  }
});

test("dynamic instructions, skills, connections, tools, and memory slots resolve concurrently", async () => {
  const { startMcpServer } = await import("./mcp-server.js");
  const tokens = new Set<string>(["dyn-token"]);
  const mcp = await startMcpServer(tokens);
  const barrierKey = Symbol.for("teve.test.concurrent-dynamic-barrier");
  const expectedParticipants = 6;
  const started: string[] = [];
  let releaseBarrier!: () => void;
  const released = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
  let allEntered!: () => void;
  const everyoneIn = new Promise<void>((resolve) => {
    allEntered = resolve;
  });
  let barrierArmed = true;
  const enter = async (label: string) => {
    if (!barrierArmed) return;
    started.push(label);
    if (started.length === expectedParticipants) {
      allEntered();
      releaseBarrier();
    }
    await released;
  };
  (globalThis as Record<symbol, unknown>)[barrierKey] = { enter, mcpUrl: mcp.url };

  const parallelRoot = copyFixture("dynamic");
  const dir = path.join(parallelRoot, "agents", "parallel-cap");
  mkdirSync(path.join(dir, "skills"), { recursive: true });
  mkdirSync(path.join(dir, "connections"), { recursive: true });
  mkdirSync(path.join(dir, "tools"), { recursive: true });
  mkdirSync(path.join(dir, "memory"), { recursive: true });
  writeFileSync(
    path.join(dir, "agent.ts"),
    `import { defineAgent } from "@nautilusengineering/teve";
export default defineAgent({
  model: "mock",
  dynamicDefinitions: "turn",
});`
  );
  writeFileSync(
    path.join(dir, "instructions.ts"),
    `import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
export default defineDynamic(async () => {
  await (globalThis as Record<symbol, { enter(l: string): Promise<void> }>)[Symbol.for("teve.test.concurrent-dynamic-barrier")]!.enter("instructions");
  return defineInstructions({ content: "Parallel instructions." });
});`
  );
  writeFileSync(
    path.join(dir, "skills", "guide.ts"),
    `import { defineDynamic, defineSkill } from "@nautilusengineering/teve/skills";
export default defineDynamic(async () => {
  await (globalThis as Record<symbol, { enter(l: string): Promise<void> }>)[Symbol.for("teve.test.concurrent-dynamic-barrier")]!.enter("skill");
  return defineSkill({ description: "Parallel skill.", content: "Follow the parallel guide." });
});`
  );
  writeFileSync(
    path.join(dir, "connections", "tracker.ts"),
    `import { defineDynamic, defineMcpClientConnection } from "@nautilusengineering/teve/connections";
export default defineDynamic(async () => {
  const shared = (globalThis as Record<symbol, { enter(l: string): Promise<void>; mcpUrl: string; token?: string }>)[Symbol.for("teve.test.concurrent-dynamic-barrier")]!;
  await shared.enter("connection");
  return defineMcpClientConnection({
    url: shared.mcpUrl,
    description: "Dynamic issue tracker.",
    headers: { Authorization: \`Bearer \${shared.token ?? "dyn-token"}\` },
  });
});`
  );
  writeFileSync(
    path.join(dir, "tools", "lookup.ts"),
    `import { z } from "zod";
import { defineDynamic, defineTool } from "@nautilusengineering/teve/tools";
export default defineDynamic(async () => {
  await (globalThis as Record<symbol, { enter(l: string): Promise<void> }>)[Symbol.for("teve.test.concurrent-dynamic-barrier")]!.enter("tool");
  return defineTool({
    description: "Look up a key.",
    inputSchema: z.object({ key: z.string() }),
    execute: async ({ key }) => ({ key }),
  });
});`
  );
  for (const slot of ["alpha", "beta"]) {
    writeFileSync(
      path.join(dir, "memory", `${slot}.ts`),
      `import { z } from "zod";
import { defineMemory } from "@nautilusengineering/teve/memory";
import { defineTool } from "@nautilusengineering/teve/tools";
export default defineMemory({
  scope: () => "${slot}",
  provider: {
    recall: { "turn.started": async () => ({ messages: [] }) },
    tools: async () => {
      await (globalThis as Record<symbol, { enter(l: string): Promise<void> }>)[Symbol.for("teve.test.concurrent-dynamic-barrier")]!.enter("memory:${slot}");
      return {
        note: defineTool({
          description: "Note in ${slot}.",
          inputSchema: z.object({ text: z.string() }),
          execute: async ({ text }) => ({ slot: "${slot}", text }),
        }),
      };
    },
  },
});`
    );
  }

  const parallelRegistry = new AgentRegistry(parallelRoot);
  expect(await parallelRegistry.load()).toEqual([]);
  const parallelWorker = await createTeveWorker({
    root: parallelRoot,
    registry: parallelRegistry,
    connection: environment.nativeConnection,
    provider: mock.provider,
    taskQueue: "teve-parallel-cap",
  });
  const parallelRunning = parallelWorker.run();
  try {
    const events: SessionOutput[] = [];
    for await (const output of sendMessage(client, {
      agent: "parallel-cap",
      session: "concurrent",
      taskQueue: "teve-parallel-cap",
      text: 'call teve__search {"query":"tracker__"}',
    })) {
      events.push(output);
    }
    await everyoneIn;
    expect(new Set(started)).toEqual(
      new Set(["instructions", "skill", "connection", "tool", "memory:alpha", "memory:beta"])
    );
    expect(events.filter((e) => e.type === "turn.error" || e.type === "tool.error")).toEqual([]);
    const found = events.find((e): e is Extract<SessionOutput, { type: "tool.result" }> => e.type === "tool.result");
    expect(found?.output).toMatchObject({ searched: 2 });

    barrierArmed = false;
    const beforeCall = mcp.requests.length;
    const callEvents: SessionOutput[] = [];
    for await (const output of sendMessage(client, {
      agent: "parallel-cap",
      session: "concurrent",
      taskQueue: "teve-parallel-cap",
      text: 'call teve__tool {"name":"tracker__list_issues","input":{"team":"TEV"}}',
    })) {
      callEvents.push(output);
    }
    const callResult = callEvents.find(
      (e): e is Extract<SessionOutput, { type: "tool.result" }> => e.type === "tool.result"
    );
    expect(callResult?.output).toEqual({ team: "TEV", issues: ["TEV-1", "TEV-2"] });
    const afterCallMethods = mcp.requests.slice(beforeCall).map((r) => r.method);
    expect(afterCallMethods).toEqual(["tools/call"]);

    tokens.add("dyn-token-2");
    (globalThis as Record<symbol, { enter(l: string): Promise<void>; mcpUrl: string; token?: string }>)[barrierKey]!.token =
      "dyn-token-2";
    const beforeHeaderSwitch = mcp.requests.length;
    const secondHeaderEvents: SessionOutput[] = [];
    for await (const output of sendMessage(client, {
      agent: "parallel-cap",
      session: "concurrent",
      taskQueue: "teve-parallel-cap",
      text: 'call teve__tool {"name":"tracker__list_issues","input":{"team":"TEV"}}',
    })) {
      secondHeaderEvents.push(output);
    }
    const secondResult = secondHeaderEvents.find(
      (e): e is Extract<SessionOutput, { type: "tool.result" }> => e.type === "tool.result"
    );
    expect(secondResult?.output).toEqual({ team: "TEV", issues: ["TEV-1", "TEV-2"] });
    const headerSwitchRequests = mcp.requests.slice(beforeHeaderSwitch);
    expect(headerSwitchRequests.map((r) => r.method)).toContain("initialize");
    expect(headerSwitchRequests.at(-1)?.authorization).toBe("Bearer dyn-token-2");
  } finally {
    parallelWorker.shutdown();
    await parallelRunning;
    await mcp.close();
    delete (globalThis as Record<symbol, unknown>)[barrierKey];
    rmSync(parallelRoot, { recursive: true, force: true });
  }
});
