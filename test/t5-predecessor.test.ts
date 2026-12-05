import { rmSync, writeFileSync } from "node:fs";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { expect, test } from "vitest";
import { answerQuestion, clearSession, getMessages, sendMessage, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { DEFAULT_TASK_QUEUE, SESSION_WORKFLOW } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

test.skipIf(process.env.TEVE_RECORD_T5_PREDECESSOR !== "1")("record native T5 predecessor", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("reply-to");
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal({
    server: {
      ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
      extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=150"],
    },
  });
  try {
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, provider: createMockProvider().provider,
    });
    await worker.runUntil(async () => {
      const { client } = environment;
      const ref = { agent: "main", session: "t5-predecessor" };
      const dest = { agent: "worker", session: "t5-destination" };
      const workflowId = sessionWorkflowId(ref);
      const initial = await client.workflow.start(SESSION_WORKFLOW, {
        workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }],
      });
      const first = client.workflow.getHandle(workflowId, initial.firstExecutionRunId);
      const collect = async <T>(stream: AsyncIterable<T>) => {
        const events = [];
        for await (const event of stream) events.push(event);
        return events;
      };
      const send = (text: string) => collect(sendMessage(client, { ...ref, text }));
      expect((await send("call who_called {}")).some((event) => event.type === "tool.result")).toBe(true);
      let steer: ReturnType<typeof send> | undefined;
      for await (const event of sendMessage(client, { ...ref, text: 'call sleep {"seconds":120}' })) {
        if (event.type === "tool.call") steer = send("steer now");
      }
      expect(steer).toBeDefined();
      await steer;
      const question = (await send('call ask_question {"question":"Which color?","options":[{"label":"Blue","description":"Cool"},{"label":"Red","description":"Warm"}]}')).at(-1);
      if (question?.type !== "question.asked") throw new Error(JSON.stringify(question));
      expect((await collect(answerQuestion(client, { ...ref, callId: question.callId, answer: "Blue" }))).at(-1)?.type).toBe("turn.end");
      await clearSession(client, ref);
      await collect(sendMessage(client, { ...ref, text: "say Recorded answer", replyTo: dest }));
      await expect.poll(() => getMessages(client, dest).catch(() => []), { timeout: 10_000 }).not.toEqual([]);
      const nextRun = async () => (await first.fetchHistory()).events?.at(-1)
        ?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
      for (let count = 0; count < 12 && !(await nextRun()); count++) await send("filler");
      expect(await nextRun()).toBeTruthy();
      const next = client.workflow.getHandle(workflowId, (await nextRun())!);
      await send("call who_called {}");
      for (const [index, handle] of [first, next].entries()) {
        writeFileSync(new URL(`./fixtures/histories/t5-before-tasks-${index + 1}.json`, import.meta.url),
          historyToJSON(await handle.fetchHistory()));
      }
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
