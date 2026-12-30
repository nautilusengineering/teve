import { cpSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { getTurnState, sendMessage, sessionWorkflowId, submitMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { workflowBundlerOptions } from "../src/model-activity.js";
import { forgetGatewayCatalog } from "../src/model-catalog.js";
import defaultAgent, { agent } from "../src/tools/agent.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
const rootModel = new MockLanguageModelV4({
  doStream: (options) => mock.model.doStream({
    ...options,
    prompt: options.prompt.filter((message) => message.role !== "user" ||
      !message.content.some((part) => part.type === "text" && part.text.startsWith("[Tasks]"))),
  }),
});
const inheritedModel = new MockLanguageModelV4({ doStream: (options) => mock.model.doStream(options) });
const auth = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "one" } };
let root: string;
let env: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", "test-model-selection".repeat(2));
  root = copyFixture("reply-to");
  const main = path.join(root, "agents", "main");
  writeFileSync(path.join(main, "agent.ts"), `
    import { defineDynamic } from "@nautilusengineering/teve";
    export default { model: defineDynamic(ctx => ctx.session.parent ? "mock-child" : "mock"), dynamicDefinitions: "step" };
  `);
  writeFileSync(path.join(main, "tools", "agent.ts"), `
    import { agent } from "@nautilusengineering/teve/tools/agent";
    export default agent({ models: {
      fast: { model: "mock-vip", description: "Quick lookups", reasoning: "low", maxOutputTokens: 51 },
      mock: "General work",
    } });
  `);
  writeFileSync(path.join(main, "tools", "foreground.ts"), `
    import { workflow } from "@nautilusengineering/teve/tools/workflow";
    export default { ...workflow({ mode: "execute" }), label: { start: () => "Research with selected model" } };
  `);
  const scoped = path.join(root, "agents", "scoped");
  cpSync(main, scoped, { recursive: true });
  writeFileSync(path.join(scoped, "tools", "agent.ts"), `
    import { defineDynamic } from "@nautilusengineering/teve/tools";
    import { agent } from "@nautilusengineering/teve/tools/agent";
    export default defineDynamic(async ctx => {
      const tenant = ctx.session.auth.current?.attributes?.tenant;
      const allowed = await ctx.memo("models", () => tenant === "one" ? "fast" : "local");
      const followUp = ctx.turn.input?.some(part => part.type === "text" && part.text.includes("resumed"));
      return agent({ models: allowed === "fast" && !followUp
        ? { fast: { model: "mock-vip", description: "Quick lookups for tenant one", reasoning: "high" } }
        : { local: { model: "mock", description: "General work", reasoning: "minimal" } } });
    });
  `);
  for (const [name, config] of [
    ["open", '"*"'],
    ["resolver", `(selection, ctx) => ({
      model: "mock-vip",
      maxOutputTokens: ctx.session.auth.current?.attributes?.tenant === "one" ? 57 : 73,
    })`],
  ] as const) {
    const dir = path.join(root, "agents", name);
    cpSync(main, dir, { recursive: true });
    writeFileSync(path.join(dir, "tools", "agent.ts"), `
      import { agent } from "@nautilusengineering/teve/tools/agent";
      export default agent({ models: ${config} });
    `);
  }
  forgetGatewayCatalog();
  const fetch = globalThis.fetch;
  vi.stubGlobal("fetch", (...[input, init]: Parameters<typeof fetch>) =>
    String(input) === "https://ai-gateway.vercel.sh/v1/models"
      ? Promise.resolve(Response.json({ data: [
        {
          id: "test/mock-vip", name: "Test VIP", type: "language", tags: ["tool-use"],
          context_window: 100_000, reasoning_options: [{ type: "effort", values: ["low", "high"] }],
        },
        { id: "test/image", name: "Test Image", type: "image", tags: [] },
      ] }))
      : fetch(input, init));
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const provider = new MockProviderV4({ languageModels: { mock: rootModel, "mock-child": inheritedModel, "mock-vip": mock.vip, "test/mock-vip": mock.vip } });
  worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await env?.teardown();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  forgetGatewayCatalog();
});

async function call(session: string, input: object, caller = auth, tool = "agent", entry = "main") {
  const events: SessionOutput[] = [];
  const text = `call ${tool} ${JSON.stringify(input)}`;
  for await (const event of sendMessage(env.client, { agent: entry, session, auth: caller, text })) events.push(event);
  return events;
}

test("only configured copies offer model keys and descriptions", () => {
  expect(agent()).toBe(defaultAgent);
  expect(agent({})).toBe(defaultAgent);
  expect(agent().inputSchema).not.toHaveProperty("properties.model");
  const tool = agent({ models: { "provider/model": "Detailed analysis" } });
  expect(tool.availableInSubagents).toBe(false);
  expect(tool.inputSchema).toHaveProperty("properties.model.enum", ["provider/model"]);
  expect(tool.inputSchema).toHaveProperty("properties.model.description", expect.stringContaining("Detailed analysis"));
  for (const models of [{}, [], null, { bad: " " }, { " ": "bad" }, { bad: { description: "bad", model: "" } }]) {
    expect(() => agent({ models: models as never })).toThrow(/agent\(\{ models \}\)/);
  }
});

test("a managed copy keeps its selected model, conversation and authority on resume", async () => {
  const session = "selected";
  const first = await call(session, { model: "fast", message: "call who_called {}" });
  const taskId = first.find((event) => event.type === "task.started")?.taskId;
  expect(taskId).toBeTruthy();
  expect(first).toContainEqual(expect.objectContaining({ type: "call.settled", output: expect.stringContaining("alice") }));
  const selected = mock.vip.doStreamCalls.at(-1);
  expect(selected).toMatchObject({ reasoning: "low", maxOutputTokens: 51 });
  expect(selected?.tools?.map(({ name }) => name)).not.toContain("agent");
  const before = mock.vip.doStreamCalls.length;
  const forbidden = await call(session, { taskId, message: "say private" }, { ...auth, attributes: { tenant: "two" } });
  expect(forbidden).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("UNKNOWN_TASK") }));
  expect(mock.vip.doStreamCalls).toHaveLength(before);
  for (const model of [undefined, "fast"]) {
    const resumed = await call(session, { taskId, model, message: "say resumed" });
    expect(resumed.some((event) => event.type === "child.opened")).toBe(false);
    expect(resumed).toContainEqual(expect.objectContaining({ type: "call.settled", taskId, output: "resumed" }));
    expect(JSON.stringify(mock.vip.doStreamCalls.at(-1)?.prompt)).toContain("who_called");
  }
  expect(mock.vip.doStreamCalls).toHaveLength(before + 2);
  const changed = await call(session, { taskId, model: "mock", message: "say changed" });
  expect(changed).toContainEqual(expect.objectContaining({
    type: "tool.error",
    message: "An agent task keeps the model it started with. This task has ended; start a new task to use another model.",
  }));
  const closed = await call(session, { taskId, message: "say closed" });
  expect(closed).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("UNKNOWN_TASK") }));
});

test("a new task inherits the copy configuration or uses a declared ID, never an arbitrary model", async () => {
  const before = inheritedModel.doStreamCalls.length;
  for (const model of [undefined, "mock"]) {
    const events = await call(`inherit-${model}`, { model, message: "say inherited" });
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", output: "inherited" }));
  }
  expect(inheritedModel.doStreamCalls).toHaveLength(before + 1);
  for (const model of ["mock-vip", "constructor"]) {
    const events = await call(`invalid-${model}`, { model, message: "say unauthorized" });
    expect(events.some((event) => event.type === "task.started" || event.type === "child.opened")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("has no model") }));
  }
});

test("program delegation uses the same allowlist for one-shot copies", async () => {
  const before = mock.vip.doStreamCalls.length;
  for (const model of ["fast", "mock-vip"]) {
    const js = `return ctx.agent("agent", { model: "${model}", message: "say one-shot" });`;
    const events = await call(`program-${model}`, { js }, auth, "foreground");
    expect(events.some((event) => event.type === "child.opened")).toBe(model === "fast");
  }
  expect(mock.vip.doStreamCalls).toHaveLength(before + 1);
});


test("a selected-model delegation continues in a labeled task after steering", async () => {
  const ref = { agent: "main", session: "selected-background" };
  const stream = mock.vip.doStream;
  const release = Promise.withResolvers<void>();
  let entered = false;
  mock.vip.doStream = async (options) => {
    entered = true;
    await release.promise;
    return await stream(options);
  };
  const initial = call(ref.session, { js: 'return ctx.agent("agent", { model: "fast", message: "say selected result" });' }, auth, "foreground");
  let taskId: string | undefined;
  try {
    await expect.poll(() => entered, { timeout: 10_000 }).toBe(true);
    expect((await getTurnState(env.client, ref)).workingTasks).toBeUndefined();
    await submitMessage(env.client, { ...ref, auth, text: "say steering received" });
    const state = () => getTurnState(env.client, ref);
    await expect.poll(state, { timeout: 10_000 }).toMatchObject({
      waitingOn: ["tasks"],
      workingTasks: [{ id: expect.any(String), tool: "foreground", label: "Research with selected model" }],
    });
    taskId = (await state()).workingTasks?.[0]?.id;
  } finally {
    mock.vip.doStream = stream;
    release.resolve();
  }
  const events = await initial;
  expect(events.filter(({ type }) => type === "child.opened")).toHaveLength(1);
  expect(events).toContainEqual(expect.objectContaining({ type: "task.started", kind: "tool", name: "foreground", taskId }));
  expect(events).toContainEqual(expect.objectContaining({
    type: "call.settled", outcome: "completed", taskId, output: "selected result",
  }));
  expect(mock.vip.doStreamCalls.at(-1)).toMatchObject({ reasoning: "low", maxOutputTokens: 51 });
});

test("a caller's dynamic list determines the schema and the selected reasoning", async () => {
  const before = rootModel.doStreamCalls.length;
  const events = await call("dynamic-caller", { model: "fast", message: "say selected" }, auth, "agent", "scoped");
  expect(rootModel.doStreamCalls[before]?.tools?.find(({ name }) => name === "agent")).toMatchObject({
    inputSchema: { properties: { model: { enum: ["fast"], description: expect.stringContaining("tenant one") } } },
  });
  expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", output: "selected" }));
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("high");

  const other = { ...auth, attributes: { tenant: "two" } };
  const next = rootModel.doStreamCalls.length;
  const rejected = await call("dynamic-caller", { model: "fast", message: "say denied" }, other, "agent", "scoped");
  expect(rootModel.doStreamCalls[next]?.tools?.find(({ name }) => name === "agent")).toMatchObject({
    inputSchema: { properties: { model: { enum: ["local"] } } },
  });
  expect(rejected.some(({ type }) => type === "task.started" || type === "child.opened")).toBe(false);
  expect(rejected).toContainEqual(expect.objectContaining({
    type: "tool.error", message: expect.stringContaining('has no model "fast"'),
  }));
});

test("an idle child keeps its binding when the next turn offers another list", async () => {
  const first = await call("dynamic-resume", { model: "fast", message: "say original" }, auth, "agent", "scoped");
  const taskId = first.find((event) => event.type === "task.started")?.taskId;
  expect(taskId).toBeTruthy();
  const before = mock.vip.doStreamCalls.length;
  const other = { ...auth, attributes: { tenant: "two" } };
  const denied = await call("dynamic-resume", { taskId, message: "say private" }, other, "agent", "scoped");
  expect(denied).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("UNKNOWN_TASK") }));
  const next = rootModel.doStreamCalls.length;
  const resumed = await call("dynamic-resume", { taskId, model: "fast", message: "say resumed" }, auth, "agent", "scoped");
  expect(rootModel.doStreamCalls[next]?.tools?.find(({ name }) => name === "agent")).toMatchObject({
    inputSchema: { properties: { model: { enum: ["local"] } } },
  });
  expect(resumed.some(({ type }) => type === "child.opened")).toBe(false);
  expect(resumed).toContainEqual(expect.objectContaining({ type: "call.settled", taskId, output: "resumed" }));
  expect(mock.vip.doStreamCalls).toHaveLength(before + 1);
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("high");
  const workflowId = sessionWorkflowId({ agent: "scoped", session: "dynamic-resume" });
  const history = await env.client.workflow.getHandle(workflowId).fetchHistory();
  await Worker.runReplayHistory({
    workflowsPath: path.resolve(import.meta.dirname, "../src/workflow.ts"),
    bundlerOptions: workflowBundlerOptions,
  }, history, workflowId);
});

test("Code Mode uses only the caller's dynamic list and rejects an unoffered effort", async () => {
  const before = mock.vip.doStreamCalls.length;
  const other = { ...auth, attributes: { tenant: "two" } };
  for (const [caller, reasoning] of [[auth, undefined], [other, undefined], [auth, "xhigh"]] as const) {
    const js = `return ctx.agent("agent", ${JSON.stringify({ model: "fast", reasoning, message: "say one-shot" })});`;
    const events = await call(`dynamic-program-${caller.attributes.tenant}-${reasoning}`, { js }, caller, "foreground", "scoped");
    expect(events.some(({ type }) => type === "child.opened")).toBe(caller === auth && reasoning === undefined);
  }
  expect(mock.vip.doStreamCalls).toHaveLength(before + 1);
});


test("open selection validates Gateway capabilities and locks the chosen effort", async () => {
  const first = await call("open-binding", { model: "Test VIP", reasoning: "high", message: "say open" }, auth, "agent", "open");
  const taskId = first.find((event) => event.type === "task.started")?.taskId;
  expect(first).toContainEqual(expect.objectContaining({ type: "call.settled", taskId, output: "open" }));
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("high");
  const resumed = await call("open-binding", { taskId, message: "say resumed" }, auth, "agent", "open");
  expect(resumed).toContainEqual(expect.objectContaining({ type: "call.settled", taskId, output: "resumed" }));
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("high");
  const changed = await call("open-binding", { taskId, reasoning: "low", message: "say denied" }, auth, "agent", "open");
  expect(changed).toContainEqual(expect.objectContaining({
    type: "tool.error",
    message: "An agent task keeps the reasoning effort it started with. This task has ended; start a new task to use another reasoning effort.",
  }));

  for (const [input, error] of [
    [{ model: "test/mock-vip", reasoning: "xhigh" }, "does not support reasoning effort"],
    [{ model: "test/image" }, "is not a tool-capable language model"],
    [{ model: "test/missing" }, "Unknown AI Gateway model"],
    [{ model: "test/mock-vip", reasoning: "extreme" }, "Invalid reasoning effort"],
  ] as const) {
    const events = await call(`open-denied-${input.model}-${"reasoning" in input ? input.reasoning : ""}`,
      { ...input, message: "say denied" }, auth, "agent", "open");
    expect(events.some(({ type }) => type === "task.started" || type === "child.opened")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining(error) }));
  }
});

test("open selection defaults to provider reasoning and supports a reasoning-only child", async () => {
  const explicitModel = await call("open-default", { model: "test/mock-vip", message: "say provider defaults" }, auth, "agent", "open");
  expect(explicitModel).toContainEqual(expect.objectContaining({ type: "call.settled", output: "provider defaults" }));
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("provider-default");
  const reasoningOnly = await call("open-effort", { reasoning: "low", message: "say inherited model" }, auth, "agent", "open");
  expect(reasoningOnly).toContainEqual(expect.objectContaining({ type: "call.settled", output: "inherited model" }));
  expect(inheritedModel.doStreamCalls.at(-1)?.reasoning).toBe("low");
});

test("a static model resolver sees the child caller and receives the selected effort", async () => {
  const other = { ...auth, attributes: { tenant: "two" } };
  for (const [caller, maxOutputTokens] of [[auth, 57], [other, 73]] as const) {
    const events = await call(`resolver-${maxOutputTokens}`, { model: "test/mock-vip", reasoning: "low", message: "say resolved" }, caller, "agent", "resolver");
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", output: "resolved" }));
    expect(mock.vip.doStreamCalls.at(-1)).toMatchObject({ maxOutputTokens, reasoning: "low" });
  }
});

test("Code Mode rejects unsupported Gateway effort before starting a child", async () => {
  const before = mock.vip.doStreamCalls.length;
  for (const reasoning of ["high", "xhigh"]) {
    const js = `return ctx.agent("agent", { model: "test/mock-vip", reasoning: "${reasoning}", message: "say open program" });`;
    const events = await call(`open-program-${reasoning}`, { js }, auth, "foreground", "open");
    expect(events.some(({ type }) => type === "child.opened")).toBe(reasoning === "high");
    if (reasoning === "xhigh") {
      expect(events).toContainEqual(expect.objectContaining({
        type: "tool.error", message: expect.stringContaining('does not support reasoning effort "xhigh"'),
      }));
    }
  }
  expect(mock.vip.doStreamCalls).toHaveLength(before + 1);
  expect(mock.vip.doStreamCalls.at(-1)?.reasoning).toBe("high");
});
