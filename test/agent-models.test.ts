import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { sendMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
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
    export default { model: defineDynamic(ctx => ctx.session.parent ? "unavailable" : "mock"), dynamicDefinitions: "step" };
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
    export default workflow({ mode: "execute" });
  `);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const provider = new MockProviderV4({ languageModels: { mock: rootModel, "mock-vip": mock.vip } });
  worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider });
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await env?.teardown();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function call(session: string, input: object, caller = auth, tool = "agent") {
  const events: SessionOutput[] = [];
  const text = `call ${tool} ${JSON.stringify(input)}`;
  for await (const event of sendMessage(env.client, { agent: "main", session, auth: caller, text })) events.push(event);
  return events;
}

test("only configured copies offer model keys and descriptions", () => {
  expect(agent()).toBe(defaultAgent);
  expect(agent().inputSchema).not.toHaveProperty("properties.model");
  const tool = agent({ models: { "provider/model": "Detailed analysis" } });
  expect(tool.availableInSubagents).toBe(false);
  expect(tool.inputSchema).toHaveProperty("properties.model.enum", ["provider/model"]);
  expect(tool.inputSchema).toHaveProperty("properties.model.description", expect.stringContaining("Detailed analysis"));
  for (const models of [{}, "*", [], null, { bad: " " }, { " ": "bad" }, { bad: { description: "bad", model: "" } }]) {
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
  const changed = await call(session, { taskId, model: "mock", message: "say changed" });
  expect(changed).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("starting model") }));
  expect(mock.vip.doStreamCalls).toHaveLength(before);
  for (const model of [undefined, "fast"]) {
    const resumed = await call(session, { taskId, model, message: "say resumed" });
    expect(resumed.some((event) => event.type === "child.opened")).toBe(false);
    expect(resumed).toContainEqual(expect.objectContaining({ type: "call.settled", taskId, output: "resumed" }));
    expect(JSON.stringify(mock.vip.doStreamCalls.at(-1)?.prompt)).toContain("who_called");
  }
  expect(mock.vip.doStreamCalls).toHaveLength(before + 2);
});

test("a new task inherits the current step model or uses a declared ID, never an arbitrary model", async () => {
  for (const model of [undefined, "mock"]) {
    const events = await call(`inherit-${model}`, { model, message: "say inherited" });
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", output: "inherited" }));
  }
  for (const model of ["mock-vip", "constructor"]) {
    const events = await call(`invalid-${model}`, { model, message: "say unauthorized" });
    expect(events.some((event) => event.type === "task.started" || event.type === "child.opened")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("must be one of") }));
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
