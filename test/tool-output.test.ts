import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, sendMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { defineTool } from "../src/define.js";
import { offloadContent, toolOutput } from "../src/tools/index.js";
import { projectToolResult, toolResultBudget } from "../src/tools/result.js";
import { defaultToolModelOutput } from "../src/vendor/eve/tools/model-output.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
const mock = createMockProvider();

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("sandbox");
  copyFileSync(
    new URL("./fixtures/claude-project/agents/coder/tools/projected.ts", import.meta.url),
    path.join(root, "agents/fetcher/agent/tools/projected.ts")
  );
  writeFileSync(path.join(root, "agents/coder/agent/tools/projected.ts"), `
    import { defineTool, offloadContent, toolOutput } from "@nautilusengineering/teve/tools";
    import { z } from "zod";

    export default defineTool({
      description: "Project a tool result using the session sandbox.",
      inputSchema: z.object({ offload: z.boolean() }),
      retries: 2,
      async execute({ offload }, ctx) {
        const sandbox = await ctx.getSandbox();
        const executions = Number(await sandbox.readTextFile({ path: "executions.txt" })) + 1;
        await sandbox.writeTextFile({ path: "executions.txt", content: String(executions) });
        return { offload, executions, secret: "client-only" };
      },
      async toModelOutput(result, ctx) {
        const sandbox = await ctx.getSandbox();
        const count = await sandbox.readTextFile({ path: "executions.txt" });
        if (!result.offload) {
          await sandbox.writeTextFile({ path: "projection.txt", content: count });
          throw new Error("Projection failed.");
        }
        return await offloadContent({
          maxBytes: 100,
          toModelOutput: () => toolOutput.json({ count, data: "abc".repeat(200) }),
        })(result, ctx);
      },
    });`);
  writeFileSync(path.join(root, "agents/coder/agent/tools/command.ts"), `
    import { defineTool } from "@nautilusengineering/teve";
    import { bash } from "@nautilusengineering/teve/tools/bash";
    export default defineTool({
      ...bash,
      execute(input, ctx) {
        return bash.execute(input, ctx);
      },
    });`);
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
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function call(agent: string, session: string, tool: string, input: unknown) {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text: `call ${tool} ${JSON.stringify(input)}` })) {
    outputs.push(output);
  }
  return outputs;
}

test("only projected output reaches the next model call and the conversation", async () => {
  for (const error of [false, true]) {
    const ref = { agent: "fetcher", session: `native-${error}` };
    const outputs = await call(ref.agent, ref.session, "projected", { error });
    expect(outputs).toContainEqual(expect.objectContaining({
      type: "tool.result", output: { raw: "client-only", error, callId: expect.any(String) },
    }));
    const shown = {
      type: error ? "error-text" : "text",
      value: error ? "This is a model error." : "This is projected text.",
    };
    const prompt = mock.model.doStreamCalls.at(-1)?.prompt;
    expect(prompt?.at(-1)).toMatchObject({ role: "tool", content: [{ type: "tool-result", output: shown }] });
    expect(JSON.stringify(prompt)).not.toContain("client-only");
    const messages = await getMessages(client, ref);
    expect(messages.find((message) => message.role === "tool")).toMatchObject({ content: [{ output: shown }] });
    expect(JSON.stringify(messages)).not.toContain("client-only");
  }
});

test("a thrown projector leaves a successful client result and keeps sandbox changes without repeating execute", async () => {
  const outputs = await call("coder", "throws", "projected", { offload: false });
  expect(outputs.filter(({ type }) => type === "tool.result" || type === "tool.error")).toEqual([
    expect.objectContaining({ type: "tool.result", output: { offload: false, executions: 1, secret: "client-only" } }),
  ]);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("The tool finished.") });
  expect(await call("coder", "throws", "bash", { command: "cat executions.txt projection.txt" })).toContainEqual(
    expect.objectContaining({ type: "tool.result", output: "11\n" })
  );
});

test("offloadContent keeps projected data in the sandbox and sends its path to the model", async () => {
  const outputs = await call("coder", "offload", "projected", { offload: true });
  expect(outputs).toContainEqual(expect.objectContaining({
    type: "tool.result", output: { offload: true, executions: 1, secret: "client-only" },
  }));
  const path = /was saved to (\/tmp\/\.eve\/tool-results\/[\w.-]+)\./.exec(JSON.stringify(outputs.at(-1)))?.[1];
  expect(path).toBeDefined();
  expect(await call("coder", "offload", "bash", { command: `cat '${path}'` })).toContainEqual(
    expect.objectContaining({ type: "tool.result", output: JSON.stringify({ count: "1", data: "abc".repeat(200) }) + "\n" })
  );
});

test("a wrapped bash export returns the raw command result and projects its text once", async () => {
  const outcomes = await call("coder", "wrapped", "command", { command: "echo wrapped" });
  expect(outcomes).toContainEqual(expect.objectContaining({
    type: "tool.result",
    tool: "command",
    output: expect.objectContaining({ status: "completed", exitCode: 0, stdout: "wrapped\n" }),
  }));
  expect(mock.model.doStreamCalls.at(-1)?.prompt.at(-1)).toMatchObject({
    role: "tool",
    content: [{ type: "tool-result", toolName: "command", output: { type: "text", value: "wrapped\n" } }],
  });
});

test("a wrapped bash keeps 40 KiB from each stream inline for the client and model", async () => {
  const write = (letter: string) => `awk 'BEGIN { for (r=0;r<512;r++) { for (i=0;i<79;i++) printf "${letter}"; print "" } }'`;
  const command = `${write("o")}; ${write("e")} >&2`;
  const outcomes = await call("coder", "wrapped-large", "command", { command });
  const result = outcomes.find((event) => event.type === "tool.result");
  const raw = result?.output as { stdout?: string; stderr?: string } | undefined;
  const stdout = ("o".repeat(79) + "\n").repeat(512);
  const stderr = ("e".repeat(79) + "\n").repeat(512);
  expect(raw?.stdout === stdout).toBe(true);
  expect(raw?.stderr === stderr).toBe(true);
  const reply = mock.model.doStreamCalls.at(-1)?.prompt.at(-1);
  const content = reply?.role === "tool" ? reply.content[0] : undefined;
  expect(content?.type === "tool-result" && content.output.type === "text" &&
    content.output.value.includes(stdout) && content.output.value.includes(stderr)).toBe(true);
});

const context = { callId: "call-1", toolName: "projection", getSandbox: async () => undefined };

test("projections enforce inline and turn budgets in UTF-8 bytes", async () => {
  const medium = "😀".repeat(25_000);
  const project = (value: string) => defineTool({
    description: "Bounds",
    inputSchema: {},
    execute: () => value,
    toModelOutput: () => toolOutput.text(value),
  });
  expect(await projectToolResult(project(medium), medium, context)).toEqual({
    clientOutput: medium,
    modelOutput: { type: "text", value: medium },
  });

  const large = "😀".repeat(200_000);
  const projected = await projectToolResult(project(large), large, context);
  expect(projected).toMatchObject({
    clientOutput: { type: "result-unavailable", reason: "inline-limit" },
    modelOutput: { type: "text", value: expect.stringContaining("Tool output shortened by") },
  });
  expect(Buffer.byteLength(JSON.stringify(projected.modelOutput))).toBeLessThanOrEqual(768 * 1024);

  const budget = toolResultBudget();
  const raw = "a".repeat(700 * 1024);
  const model = { type: "text", value: raw } as const;
  for (let i = 0; i < 2; i++) {
    expect(budget({ clientOutput: raw, modelOutput: model })).toEqual({ clientOutput: raw, modelOutput: model });
  }
  expect(budget({ clientOutput: raw, modelOutput: model })).toMatchObject({
    clientOutput: { reason: "turn-limit" },
    modelOutput: { type: "error-text", value: expect.stringContaining("turn reached") },
  });
  const small = { clientOutput: "small", modelOutput: { type: "text", value: "small" } } as const;
  expect(budget(small)).toEqual(small);
});

test("a media projection finishes with a model error and no extra execution", async () => {
  const projected = defineTool({
    description: "Media",
    inputSchema: {},
    execute: () => ({ filename: "test.png" }),
    toModelOutput: () => ({
      type: "content",
      value: [{ type: "file", data: { type: "url", url: "https://example.com/test.png" }, mediaType: "image/png" }],
    }),
  });
  expect(await projectToolResult(projected, { filename: "test.png" }, context)).toEqual({
    clientOutput: { filename: "test.png" },
    modelOutput: { type: "error-text", value: "The tool finished. Media from tools is not supported yet." },
  });
});

test("offloadContent can give a summary without a sandbox", async () => {
  expect(await offloadContent({ maxBytes: 100, fallback: "summary" })("abc".repeat(200), {
    ...context,
    defaultModelOutput: defaultToolModelOutput,
  })).toMatchObject({ type: "text", value: expect.stringContaining("Only a summary is shown") });
});
