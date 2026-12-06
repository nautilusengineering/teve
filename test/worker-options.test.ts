import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { submitMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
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
