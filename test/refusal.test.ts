import { rmSync } from "node:fs";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { createAnthropic } from "@ai-sdk/anthropic";
import { customProvider } from "ai";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type SessionOutput, sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { MODEL_REFUSED } from "../src/refusal.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

let requests = 0;
const sse = (events: Record<string, unknown>[]) =>
  events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
const anthropic = createAnthropic({
  apiKey: "not-a-key",
  fetch: async (_url, init) => {
    requests += 1;
    const refuses = String(init?.body).includes("refuse");
    const usage = { input_tokens: 10, output_tokens: 0 };
    const message = { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage };
    const text = [
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello." } },
      { type: "content_block_stop", index: 0 },
    ];
    const body = sse([
      { type: "message_start", message },
      ...(refuses ? [] : text),
      { type: "message_delta", delta: { stop_reason: refuses ? "refusal" : "end_turn", stop_sequence: null }, usage: { output_tokens: refuses ? 0 : 2 } },
      { type: "message_stop" },
    ]);
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  },
});
const provider = customProvider({ languageModels: { "claude-sonnet-5-5": anthropic("claude-sonnet-5-5") } });
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture("refusal");
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider });
  running = worker.run();
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const turn = async (session: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "plain", session, text })) outputs.push(output);
  return outputs.filter((output) => output.type !== "text.delta");
};

test("a turn that the model refused ends with an error, after one model call", async () => {
  requests = 0;
  expect((await turn("refused", "please refuse")).at(-1)).toEqual({ type: "turn.error", message: MODEL_REFUSED });
  expect(requests).toBe(1);
});

test("a turn that the model answered ends as before", async () => {
  expect((await turn("answered", "hello")).at(-1)).toEqual({ type: "turn.end", text: "Hello." });
});
