import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, type SessionOutput, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { cacheAwareWaitHint, modelCacheProfile, promptCaching } from "../src/prompt-cache.js";
import { MODEL_TOPIC } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider({
  claude: { provider: "anthropic.messages" },
  "anthropic/claude": { provider: "gateway" },
  "openai/gpt": { provider: "gateway" },
});
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("prompt-cache");
  for (const cadence of ["turn", "step"]) {
    const dir = path.join(root, "agents", `waits-${cadence}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "instructions.md"), "Stable instructions.");
    writeFileSync(path.join(dir, "agent.ts"), `import { defineAgent, defineDynamic } from "@nautilusengineering/teve";
export default defineAgent({
  dynamicDefinitions: "${cadence}",
  modelOptions: { experimentalCacheAwareWaits: true },
  model: defineDynamic(({ turn }) => {
    const input = turn.input?.[0];
    const text = input?.type === "text" ? input.text : "";
    if (text === "disable") return { model: "claude", modelOptions: { experimentalCacheAwareWaits: false } };
    if (text === "hourly") return { model: "claude", modelOptions: { promptCache: { anthropic: { ttl: "1h" } } } };
    if (text === "other") return "openai/gpt";
    return "anthropic/claude";
  }),
});`);
  }
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const turn = async (agent: string, session: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) outputs.push(output);
  return outputs.filter((output) => output.type !== "text.delta");
};

const FIVE_MINUTES = { anthropic: { cacheControl: { type: "ephemeral" } }, bedrock: { cachePoint: { type: "default" } } };
const ONE_HOUR = {
  anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } },
  bedrock: { cachePoint: { type: "default", ttl: "1h" } },
};

type Call = (typeof mock.model.doStreamCalls)[number];
const callsOf = (modelId: string): Call[] => (mock.models[modelId] ?? mock.model).doStreamCalls;
const breakpoints = (call: Call) => ({
  tools: (call.tools ?? []).flatMap((tool) =>
    "providerOptions" in tool && tool.providerOptions !== undefined ? [[tool.name, tool.providerOptions]] : []
  ),
  messages: call.prompt.flatMap((message, index) =>
    message.providerOptions === undefined ? [] : [[index, message.role, message.providerOptions]]
  ),
});

test("cache wait hints require opt-in and an effective Anthropic cache", () => {
  const gateway = { gateway: true, provider: "anthropic" };
  const direct = { gateway: false, provider: "anthropic", anthropicCache: { ttl: "5m" as const } };
  const enabled = { experimentalCacheAwareWaits: true };
  expect(cacheAwareWaitHint({ modelProfile: direct })).toBeUndefined();
  expect(cacheAwareWaitHint(enabled)).toBeUndefined();
  expect(cacheAwareWaitHint({ ...enabled, modelProfile: { ...gateway, provider: "openai" } })).toBeUndefined();
  for (const caching of [false, "none", "other"]) {
    expect(cacheAwareWaitHint({ ...enabled, modelProfile: gateway, providerOptions: { gateway: { caching } } })).toBeUndefined();
  }
  const five = cacheAwareWaitHint({ ...enabled, modelProfile: direct });
  expect(five).toContain("<=240s");
  expect(five).toContain("never shorten requested delays");
  expect(cacheAwareWaitHint({ ...enabled, modelProfile: gateway })).toBe(five);
  const hour = cacheAwareWaitHint({ ...enabled, modelProfile: { ...gateway, anthropicCache: { ttl: "1h" } } });
  expect(hour).toContain("<=3000s");
  const cleared = cacheAwareWaitHint({}, hour);
  expect(cleared).toContain("no longer uses the 1h wait budget");
  expect(cacheAwareWaitHint({}, cleared)).toBeUndefined();
});

test.each(["turn", "step"])("wait hints follow %s model selections without replacing the requested delay", async (cadence) => {
  const agent = `waits-${cadence}`;
  const session = "changing-cache";
  const request = "Wait 901 seconds before checking.";
  for (const text of [request, "again", "other", "other", "hourly", "disable"]) {
    expect((await turn(agent, session, text)).at(-1)).toEqual({ type: "turn.end", text: `You said: ${text}` });
  }
  const call = callsOf("claude").at(-1)!;
  expect(call.prompt[0]).toMatchObject({ role: "system", content: "Stable instructions.", providerOptions: FIVE_MINUTES });
  const users = call.prompt.flatMap((message) => message.role === "user"
    ? message.content.flatMap((part) => part.type === "text" ? [part.text] : [])
    : []);
  expect(users).toEqual([
    expect.stringContaining("<=240s"),
    request,
    "again",
    expect.stringContaining("no longer uses the 5m wait budget"),
    "other",
    "other",
    expect.stringContaining("<=3000s"),
    "hourly",
    expect.stringContaining("no longer uses the 1h wait budget"),
    "disable",
  ]);
  const history = await getMessages(client, { agent, session });
  expect(history.filter(({ role }) => role === "user").map(({ content }) => content)).toEqual(users);
});

test("a call to an Anthropic model has a breakpoint on the last tool, on the instructions, and on the conversation", async () => {
  expect((await turn("claude", "default", "first")).at(-1)).toEqual({ type: "turn.end", text: "You said: first" });

  const [first] = callsOf("claude").slice(-1) as [Call];
  expect(first.prompt.map((message) => message.role)).toEqual(["system", "user"]);
  expect(breakpoints(first)).toEqual({
    tools: [["get_weather", FIVE_MINUTES]],
    messages: [
      [0, "system", FIVE_MINUTES],
      [1, "user", FIVE_MINUTES],
    ],
  });

  await turn("claude", "default", "second");
  const [second] = callsOf("claude").slice(-1) as [Call];
  expect(second.prompt.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
  expect(breakpoints(second).messages).toEqual([
    [0, "system", FIVE_MINUTES],
    [2, "assistant", FIVE_MINUTES],
    [3, "user", FIVE_MINUTES],
  ]);
  expect(await getMessages(client, { agent: "claude", session: "default" })).toEqual([
    { role: "user", content: "first" },
    expect.objectContaining({ role: "assistant" }),
    { role: "user", content: "second" },
    expect.objectContaining({ role: "assistant" }),
  ]);
  expect(JSON.stringify(await getMessages(client, { agent: "claude", session: "default" }))).not.toContain("cacheControl");
});

test("each model call of a turn has its own breakpoints, and none of the call before", async () => {
  const before = callsOf("claude").length;
  expect((await turn("claude", "steps", "weather in Paris")).at(-1)).toMatchObject({ type: "turn.end" });
  await turn("claude", "steps", "time");

  const calls = callsOf("claude").slice(before);
  expect(calls.map((call) => call.prompt.map((message) => message.role))).toEqual([
    ["system", "user"],
    ["system", "user", "assistant", "tool"],
    ["system", "user", "assistant", "tool", "assistant", "user"],
    ["system", "user", "assistant", "tool", "assistant", "user", "assistant", "tool"],
  ]);
  expect(calls.map((call) => breakpoints(call).messages.map(([index]) => index))).toEqual([
    [0, 1],
    [0, 2, 3],
    [0, 4, 5],
    [0, 6, 7],
  ]);
  for (const call of calls) expect(breakpoints(call).tools).toEqual([["get_weather", FIVE_MINUTES]]);
});

test('`promptCache: { anthropic: { ttl: "1h" } }` gives every breakpoint the 1-hour cache', async () => {
  await turn("hourly", "hour", "first");
  await turn("hourly", "hour", "second");

  expect(breakpoints(callsOf("claude").at(-1) as Call)).toEqual({
    tools: [["get_weather", ONE_HOUR]],
    messages: [
      [0, "system", ONE_HOUR],
      [2, "assistant", ONE_HOUR],
      [3, "user", ONE_HOUR],
    ],
  });
});

test("a model that teve does not know as Anthropic's gets breakpoints only when `promptCache` asks for them", async () => {
  await turn("plain", "plain", "hello");
  expect(breakpoints(mock.model.doStreamCalls.at(-1) as Call)).toEqual({ tools: [], messages: [] });
  expect(mock.model.doStreamCalls.at(-1)?.providerOptions).toBeUndefined();

  await turn("marked", "marked", "hello");
  expect(breakpoints(mock.model.doStreamCalls.at(-1) as Call)).toEqual({
    tools: [["get_weather", FIVE_MINUTES]],
    messages: [
      [0, "system", FIVE_MINUTES],
      [1, "user", FIVE_MINUTES],
    ],
  });
});

test("an Anthropic model of the AI Gateway gets the Gateway's automatic caching, and breakpoints only for the 1-hour cache", async () => {
  await turn("gateway", "auto", "hello");
  const auto = callsOf("anthropic/claude").at(-1) as Call;
  expect(auto.providerOptions).toEqual({ gateway: { caching: "auto", cacheAnchorMessageIndex: 0 } });
  expect(breakpoints(auto)).toEqual({ tools: [], messages: [] });

  await turn("gateway-hourly", "hour", "hello");
  const hourly = callsOf("anthropic/claude").at(-1) as Call;
  expect(hourly.providerOptions).toBeUndefined();
  expect(breakpoints(hourly)).toEqual({
    tools: [["get_weather", ONE_HOUR]],
    messages: [
      [0, "system", ONE_HOUR],
      [1, "user", ONE_HOUR],
    ],
  });
});

test("another model of the AI Gateway gets the Gateway's automatic caching, and it refuses `promptCache`", async () => {
  await turn("gateway-other", "auto", "hello");
  const call = callsOf("openai/gpt").at(-1) as Call;
  expect(call.providerOptions).toEqual({ gateway: { caching: "auto" } });
  expect(breakpoints(call)).toEqual({ tools: [], messages: [] });

  const calls = callsOf("openai/gpt").length;
  expect(await turn("gateway-refused", "refused", "hello")).toEqual([
    { type: "message.user", text: "hello", id: expect.any(String) },
    {
      type: "turn.error",
      message:
        'modelOptions.promptCache applies to Anthropic models and to models that teve calls directly, but "openai/gpt" routes through AI Gateway, which manages its own prompt caching. Remove promptCache.',
    },
  ]);
  expect(callsOf("openai/gpt").length).toBe(calls);
});

test("eve's model profile decides which calls teve caches", () => {
  const model = (provider: string, modelId: string) => ({ specificationVersion: "v4" as const, provider, modelId });
  const profile = (provider: string, modelId: string, ...rest: [Parameters<typeof modelCacheProfile>[1]?]) =>
    modelCacheProfile(model(provider, modelId) as Parameters<typeof modelCacheProfile>[0], rest[0]);

  expect(profile("anthropic.messages", "claude-sonnet-5-5")).toEqual({
    gateway: false,
    provider: "anthropic",
    anthropicCache: { ttl: "5m" },
    nativeCompaction: "anthropic",
  });
  expect(profile("amazon-bedrock", "us.anthropic.claude-sonnet-5-5")).toMatchObject({ anthropicCache: { ttl: "5m" } });
  expect(profile("openai.responses", "gpt-6")).toEqual({
    gateway: false,
    provider: "openai",
    nativeCompaction: "openai",
  });
  expect(profile("amazon-bedrock", "arn:aws:bedrock:us-east-1:1:application-inference-profile/x")).toBeUndefined();
  expect(
    profile("amazon-bedrock", "arn:aws:bedrock:us-east-1:1:application-inference-profile/x", { anthropic: { ttl: "1h" } })
  ).toMatchObject({ anthropicCache: { ttl: "1h" } });
  expect(profile("gateway", "anthropic/claude-sonnet-5.5")).toEqual({
    gateway: true,
    provider: "anthropic",
    nativeCompaction: "anthropic",
  });
  expect(profile("gateway", "anthropic/claude-sonnet-5.5", { anthropic: { ttl: "5m" } })).toEqual({
    gateway: true,
    provider: "anthropic",
    nativeCompaction: "anthropic",
  });
});

test("the session's stream has the usage of each model call, with the tokens that the cache read and wrote", async () => {
  await turn("claude", "usage", "hello");

  const stream = WorkflowStreamClient.create(client, sessionWorkflowId({ agent: "claude", session: "usage" }));
  const end = await stream.getOffset();
  const finishes: { usage?: unknown }[] = [];
  for await (const item of stream.subscribe<Uint8Array>([MODEL_TOPIC], 0, { resultType: true })) {
    const part = JSON.parse(new TextDecoder().decode(item.data)) as { type: string; usage?: unknown };
    if (part.type === "finish") finishes.push(part);
    if (item.offset >= end - 1 || finishes.length > 0) break;
  }

  expect(finishes).toEqual([
    expect.objectContaining({
      usage: {
        inputTokens: { total: expect.any(Number), noCache: expect.any(Number), cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
    }),
  ]);
});

test("promptCaching splits cached base system blocks from uncached volatile blocks within Anthropic's breakpoint budget", () => {
  const direct = promptCaching({ gateway: false, provider: "anthropic", anthropicCache: { ttl: "5m" } });
  expect(direct.system(["Base rules.", "Volatile tail."], "Task note.")).toEqual([
    { role: "system", content: "Base rules.", providerOptions: FIVE_MINUTES },
    { role: "system", content: "Volatile tail.\n\nTask note." },
  ]);
  expect(direct.system(["", "Volatile only."])).toEqual([
    { role: "system", content: "Volatile only." },
  ]);

  const gatewayAuto = promptCaching({ gateway: true, provider: "anthropic" });
  expect(gatewayAuto.system(["Base rules.", "Volatile tail."])).toEqual([
    { role: "system", content: "Base rules." },
    { role: "system", content: "Volatile tail." },
  ]);

  const plain = promptCaching(undefined);
  expect(plain.system(["Base rules.", "Volatile tail."], "Task note.")).toBe(
    "Base rules.\n\nVolatile tail.\n\nTask note."
  );
});

test("split system blocks, role: user announcements, and ephemeralContext preserve the cached system prefix", async () => {
  const splitRoot = copyFixture("prompt-cache");
  const agentDir = path.join(splitRoot, "agents", "split");
  mkdirSync(path.join(agentDir, "instructions"), { recursive: true });
  writeFileSync(path.join(agentDir, "agent.ts"), 'export default { model: "claude" };');
  writeFileSync(path.join(agentDir, "instructions.md"), "Stable base instructions.");
  writeFileSync(
    path.join(agentDir, "instructions", "10-volatile.ts"),
    `import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
export default defineDynamic(() => defineInstructions({
  content: String(globalThis[Symbol.for("teve.test.volatile")] ?? "v1"),
  cache: false,
}));`
  );
  writeFileSync(
    path.join(agentDir, "instructions", "20-org.ts"),
    `import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
export default defineDynamic(() => defineInstructions({
  content: String(globalThis[Symbol.for("teve.test.org")] ?? "Org: Alpha"),
  role: "user",
}));`
  );

  const volatileKey = Symbol.for("teve.test.volatile");
  const orgKey = Symbol.for("teve.test.org");
  Object.assign(globalThis, { [volatileKey]: "Volatile v1", [orgKey]: "Org: Alpha" });
  const splitRegistry = new AgentRegistry(splitRoot);
  expect(await splitRegistry.load()).toEqual([]);
  const splitWorker = await createTeveWorker({
    root: splitRoot,
    registry: splitRegistry,
    connection: environment.nativeConnection,
    provider: mock.provider,
    taskQueue: "teve-split-cache",
  });
  const splitRunning = splitWorker.run();
  try {
    const runSplitTurn = async (text: string, ephemeralContext?: readonly string[]) => {
      const outputs: SessionOutput[] = [];
      for await (const output of sendMessage(client, {
        agent: "split",
        session: "split-session",
        taskQueue: "teve-split-cache",
        text,
        ...(ephemeralContext !== undefined && { ephemeralContext }),
      })) {
        outputs.push(output);
      }
      return outputs;
    };

    const before = callsOf("claude").length;
    await runSplitTurn("first", ["Current screen: Dashboard"]);
    const firstCall = callsOf("claude")[before]!;
    expect(firstCall.prompt.map((message) => message.role)).toEqual(["system", "system", "user", "user", "user"]);
    expect(firstCall.prompt[0]).toMatchObject({ role: "system", content: "Stable base instructions.", providerOptions: FIVE_MINUTES });
    expect(firstCall.prompt[1]).toEqual({ role: "system", content: "Volatile v1" });
    expect(JSON.stringify(firstCall.prompt.slice(2))).toContain("Org: Alpha");
    expect(JSON.stringify(firstCall.prompt.slice(2))).toContain("Current screen: Dashboard");
    expect(breakpoints(firstCall).messages.length).toBeLessThanOrEqual(3);

    const storedAfterFirst = await getMessages(client, { agent: "split", session: "split-session" });
    expect(JSON.stringify(storedAfterFirst)).toContain("Org: Alpha");
    expect(JSON.stringify(storedAfterFirst)).not.toContain("Current screen: Dashboard");

    Object.assign(globalThis, { [volatileKey]: "Volatile v2" });
    await runSplitTurn("second");
    const secondCall = callsOf("claude")[before + 1]!;
    expect(secondCall.prompt[0]).toMatchObject({ role: "system", content: "Stable base instructions.", providerOptions: FIVE_MINUTES });
    expect(secondCall.prompt[1]).toEqual({ role: "system", content: "Volatile v2" });
    const orgMatchesSecond = JSON.stringify(secondCall.prompt).match(/Org: Alpha/g) ?? [];
    expect(orgMatchesSecond).toHaveLength(1);
    expect(JSON.stringify(secondCall.prompt)).not.toContain("Current screen: Dashboard");

    Object.assign(globalThis, { [orgKey]: "Org: Beta" });
    await runSplitTurn("third");
    const thirdCall = callsOf("claude")[before + 2]!;
    expect(thirdCall.prompt[0]).toMatchObject({ role: "system", content: "Stable base instructions.", providerOptions: FIVE_MINUTES });
    expect(JSON.stringify(thirdCall.prompt)).toContain("Org: Alpha");
    expect(JSON.stringify(thirdCall.prompt)).toContain("Org: Beta");
    expect(breakpoints(thirdCall).messages.length).toBeLessThanOrEqual(3);

    await expect(
      runSplitTurn("too many", Array.from({ length: 33 }, (_, i) => `item-${i}`))
    ).rejects.toThrow("at most 32 entries");
    await expect(
      runSplitTurn("too big", ["x".repeat(65 * 1024)])
    ).rejects.toThrow("64 KiB limit");
  } finally {
    splitWorker.shutdown();
    await splitRunning;
    rmSync(splitRoot, { recursive: true, force: true });
    Reflect.deleteProperty(globalThis, volatileKey);
    Reflect.deleteProperty(globalThis, orgKey);
  }
});

test("step-level role: user instructions survive failed steps and re-announce immediately after mid-turn compaction", async () => {
  const retryRoot = copyFixture("prompt-cache");
  const retryDir = path.join(retryRoot, "agents", "step-user");
  const compactDir = path.join(retryRoot, "agents", "compact-user");
  mkdirSync(path.join(retryDir, "instructions"), { recursive: true });
  mkdirSync(path.join(compactDir, "instructions"), { recursive: true });
  mkdirSync(path.join(compactDir, "tools"), { recursive: true });

  const stepOrgKey = Symbol.for("teve.test.step-org");
  Object.assign(globalThis, { [stepOrgKey]: "Org: Step1" });
  writeFileSync(
    path.join(retryDir, "agent.ts"),
    'export default { model: "claude", dynamicDefinitions: "step" };'
  );
  writeFileSync(path.join(retryDir, "instructions.md"), "Step agent.");
  writeFileSync(
    path.join(retryDir, "instructions", "10-org.ts"),
    `import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
export default defineDynamic((ctx) =>
  ctx.stage === "opening"
    ? null
    : defineInstructions({ content: String(globalThis[Symbol.for("teve.test.step-org")]), role: "user" })
);`
  );

  writeFileSync(
    path.join(compactDir, "agent.ts"),
    'export default { model: "claude", compaction: { contextWindow: 4_000, threshold: 0.5 } };'
  );
  writeFileSync(path.join(compactDir, "instructions.md"), "Compact agent.");
  writeFileSync(
    path.join(compactDir, "instructions", "10-org.ts"),
    `import { defineInstructions } from "@nautilusengineering/teve/instructions";
export default defineInstructions({ content: "Org: MustSurviveCompaction", role: "user" });`
  );
  writeFileSync(
    path.join(compactDir, "tools", "big_note.ts"),
    `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Return a large payload to trigger mid-turn compaction.",
  inputSchema: { type: "object" },
  execute: () => ({ data: "payload ".repeat(1_200) }),
});`
  );

  const retryRegistry = new AgentRegistry(retryRoot);
  expect(await retryRegistry.load()).toEqual([]);
  const retryMock = createMockProvider({ claude: { provider: "anthropic.messages" } });
  let failStep = true;
  const retryModel = retryMock.provider.languageModel("claude");
  const origDoStream = retryModel.doStream.bind(retryModel);
  retryModel.doStream = async (options) => {
    if (failStep && JSON.stringify(options.prompt).includes("Org: Step1")) {
      throw ApplicationFailure.nonRetryable("Simulated step failure after prepareStep.");
    }
    return origDoStream(options);
  };
  const retryWorker = await createTeveWorker({
    root: retryRoot,
    registry: retryRegistry,
    connection: environment.nativeConnection,
    provider: retryMock.provider,
    taskQueue: "teve-user-inst-edge",
  });
  const retryRunning = retryWorker.run();
  try {
    const run = async (agent: string, session: string, text: string) => {
      const outputs: SessionOutput[] = [];
      for await (const output of sendMessage(client, { agent, session, taskQueue: "teve-user-inst-edge", text })) {
        outputs.push(output);
      }
      return outputs;
    };

    const failEvents = await run("step-user", "fail-step", "trigger failure");
    expect(failEvents.at(-1)?.type).toBe("turn.error");

    failStep = false;
    const beforeRetry = retryMock.models.claude!.doStreamCalls.length;
    const okEvents = await run("step-user", "fail-step", "recovered");
    expect(okEvents.at(-1)?.type).toBe("turn.end");
    expect(JSON.stringify(retryMock.models.claude!.doStreamCalls[beforeRetry]!.prompt)).toContain("Org: Step1");

    await run("compact-user", "mid-turn-compact", `one ${"word ".repeat(120)}`);
    await run("compact-user", "mid-turn-compact", `two ${"word ".repeat(120)}`);
    const beforeCompact = retryMock.models.claude!.doStreamCalls.length;
    const compactEvents = await run("compact-user", "mid-turn-compact", "call big_note {}");
    expect(compactEvents.at(-1)?.type).toBe("turn.end");
    expect(compactEvents.some((event) => event.type === "context.settled" && event.outcome === "completed")).toBe(true);
    const compactCalls = retryMock.models.claude!.doStreamCalls.slice(beforeCompact);
    expect(compactCalls.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(compactCalls.at(-1)!.prompt)).toContain("Org: MustSurviveCompaction");
    const storedCompact = await getMessages(client, { agent: "compact-user", session: "mid-turn-compact" });
    expect(JSON.stringify(storedCompact)).toContain("Org: MustSurviveCompaction");
  } finally {
    retryWorker.shutdown();
    await retryRunning;
    rmSync(retryRoot, { recursive: true, force: true });
    Reflect.deleteProperty(globalThis, stepOrgKey);
  }
});
