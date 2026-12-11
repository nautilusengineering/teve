import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { sendMessage, submitMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, bundleTeveWorkflows, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const GATE = Symbol.for("teve.test.slow-tool");
const gate = { started: Promise.withResolvers<void>(), outcome: Promise.withResolvers<string>() };
let root: string;
let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  Object.assign(globalThis, { [GATE]: gate });
  writeFileSync(path.join(root, "agents/waiter/tools/slow.ts"), `
    import { setTimeout } from "node:timers/promises";
    import { defineTool } from "@nautilusengineering/teve";
    export default defineTool({
      description: "Take two seconds, unless the call is cancelled first.",
      inputSchema: {},
      async execute(_input, { abortSignal }) {
        const gate = globalThis[Symbol.for("teve.test.slow-tool")];
        gate.started.resolve();
        try {
          await setTimeout(2_000, undefined, { signal: abortSignal });
          gate.outcome.resolve("finished");
        } catch (error) {
          gate.outcome.resolve("cancelled");
          throw error;
        }
        return "done";
      },
    });
  `);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal({
    server: cli ? { executable: { type: "existing-path", path: cli } } : {},
  });
});

afterAll(async () => {
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
  Reflect.deleteProperty(globalThis, GATE);
});

test("a stopping worker lets a running tool call finish within its shutdown grace time", async () => {
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    provider: createMockProvider().provider,
    shutdownGraceTime: "30 seconds",
  });
  const running = worker.run();
  await submitMessage(environment.client, { agent: "waiter", session: "drain", text: "call slow {}" });
  await gate.started.promise;

  const stopping = Date.now();
  worker.shutdown();
  await running;

  expect(await gate.outcome.promise).toBe("finished");
  expect(Date.now() - stopping).toBeLessThan(30_000);
});

test("bundleTeveWorkflows writes a runnable workflow bundle to disk and keeps polyfills first with webpackConfigHook", async () => {
  const bundleDir = mkdtempSync(path.join(tmpdir(), "teve-bundle-test-"));
  const customEntry = path.join(bundleDir, "custom-entry.js");
  writeFileSync(customEntry, "export const customEntryLoaded = true;\n");
  let finalEntry: string[] = [];
  try {
    const outputPath = path.join(bundleDir, "nested", "workflow-bundle.js");
    const workflowBundle = await bundleTeveWorkflows({
      outputPath,
      logger: new DefaultLogger("ERROR"),
      webpackConfigHook: (config) => ({
        ...config,
        entry: [customEntry, ...(Array.isArray(config.entry) ? config.entry : [])],
        plugins: [
          ...(config.plugins ?? []),
          {
            apply(compiler) {
              const main = compiler.options.entry as { main?: { import?: string[] } };
              finalEntry = main.main?.import ?? [];
            },
          },
        ],
      }),
    });
    expect(workflowBundle).toEqual({ codePath: path.resolve(outputPath) });
    expect(existsSync(workflowBundle.codePath)).toBe(true);
    expect(readFileSync(workflowBundle.codePath, "utf8").length).toBeGreaterThan(1_000);
    expect(finalEntry.length).toBeGreaterThanOrEqual(2);
    expect(finalEntry[0]).toContain("polyfills-workflow");
    expect(finalEntry[1]).toBe(customEntry);

    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root,
      registry,
      connection: environment.nativeConnection,
      provider: createMockProvider().provider,
      taskQueue: "teve-prebuilt-disk",
      workflowBundle,
    });
    const running = worker.run();
    try {
      let text = "";
      for await (const event of sendMessage(environment.client, {
        agent: "waiter",
        session: "prebuilt-disk",
        text: "say hello from disk bundle",
        taskQueue: "teve-prebuilt-disk",
      })) {
        if (event.type === "turn.end") text = event.text;
      }
      expect(text).toBe("hello from disk bundle");
    } finally {
      worker.shutdown();
      await running;
    }
  } finally {
    rmSync(bundleDir, { recursive: true, force: true });
  }
});

test("bundleTeveWorkflows returns an in-memory workflow bundle when outputPath is omitted", async () => {
  const workflowBundle = await bundleTeveWorkflows({
    logger: new DefaultLogger("ERROR"),
  });
  expect(typeof workflowBundle.code).toBe("string");
  expect(workflowBundle.code.length).toBeGreaterThan(1_000);

  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    provider: createMockProvider().provider,
    taskQueue: "teve-prebuilt-memory",
    workflowBundle,
  });
  const running = worker.run();
  try {
    let text = "";
    for await (const event of sendMessage(environment.client, {
      agent: "waiter",
      session: "prebuilt-memory",
      text: "say hello from memory bundle",
      taskQueue: "teve-prebuilt-memory",
    })) {
      if (event.type === "turn.end") text = event.text;
    }
    expect(text).toBe("hello from memory bundle");
  } finally {
    worker.shutdown();
    await running;
  }
});

test("bundleTeveWorkflows rejects an empty outputPath", async () => {
  await expect(bundleTeveWorkflows({ outputPath: "   " })).rejects.toThrow("outputPath");
});
