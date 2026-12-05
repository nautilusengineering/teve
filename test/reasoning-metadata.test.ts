import { rmSync } from "node:fs";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { expect, test } from "vitest";
import { sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
// Anthropic sends a thinking block's signature on a delta with no text, and nothing on the block's end.
const thinking: Part[] = [
  { type: "reasoning-start", id: "thinking" },
  { type: "reasoning-delta", id: "thinking", delta: "The user wants an echo." },
  { type: "reasoning-delta", id: "thinking", delta: "", providerMetadata: { anthropic: { signature: "signature-1" } } },
  { type: "reasoning-end", id: "thinking" },
];
const model = new MockLanguageModelV4({
  doStream: async ({ prompt }) => {
    const answers = prompt.at(-1)?.role === "tool" || model.doStreamCalls.length > 2;
    return {
      stream: convertArrayToReadableStream<Part>([
        { type: "stream-start", warnings: [] },
        ...(answers
          ? ([
              { type: "text-start", id: "answer" },
              { type: "text-delta", id: "answer", delta: "done" },
              { type: "text-end", id: "answer" },
            ] satisfies Part[])
          : [...thinking, { type: "tool-call", toolCallId: "call-1", toolName: "echo_value", input: "{}" } satisfies Part]),
        { type: "finish", finishReason: { unified: answers ? "stop" : "tool-calls", raw: undefined }, usage },
      ]),
    };
  },
});

test("a thinking block's signature reaches the next model call and the next turn", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture();
  const registry = new AgentRegistry(root);
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  try {
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root,
      registry,
      connection: environment.nativeConnection,
      provider: new MockProviderV4({ languageModels: { mock: model } }),
    });
    await worker.runUntil(async () => {
      const turn = async (text: string) => {
        const outputs = [];
        for await (const event of sendMessage(environment.client, { agent: "waiter", session: "thinking", text })) outputs.push(event);
        return outputs.at(-1);
      };
      expect(await turn("echo")).toEqual({ type: "turn.end", text: "done" });
      expect(await turn("again")).toEqual({ type: "turn.end", text: "done" });
    });

    const sent = model.doStreamCalls.map(({ prompt }) =>
      prompt.flatMap((message) =>
        message.role === "assistant" ? message.content.filter((part) => part.type === "reasoning") : []
      )
    );
    const block = { type: "reasoning", text: "The user wants an echo.", providerOptions: { anthropic: { signature: "signature-1" } } };
    expect(sent).toEqual([[], [block], [block]]);
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
