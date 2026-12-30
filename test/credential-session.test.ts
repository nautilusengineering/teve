import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { expect, test } from "vitest";
import { sendMessage, sessionWorkflowId, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { createTeveWorker, defineModel } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

test("a protected model uses each caller's credential inside the worker only", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture();
  writeFileSync(path.join(root, "agents/echo/agent.ts"), 'export default { model: "protected" };');
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const mock = createMockProvider();
  const resolved: string[] = [];
  const key = "fixture-worker-key-";
  const worker = await createTeveWorker({
    root, connection: env.nativeConnection, provider: mock.provider,
    modelCredentials: [defineModel({
      id: "protected", authKey: "account",
      auth: { getToken: async ({ caller }) => ({ token: key + caller.attributes.tenant }) },
      create({ token }) {
        resolved.push(token);
        return mock.vip;
      },
    })],
  });
  const running = worker.run();
  try {
    for (const tenant of ["first", "second", ""]) {
      const ref = { agent: "echo", session: "credential-" + tenant };
      const auth = tenant ? {
        principalType: "user", authenticator: "test", principalId: "same", attributes: { tenant },
      } : undefined;
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, { ...ref, auth, text: "say ok" })) events.push(event);
      expect(events.at(-1)?.type).toBe(tenant ? "turn.end" : "turn.error");
      const history = await env.client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
      for (const event of history.events ?? []) {
        const payloads = event.activityTaskCompletedEventAttributes?.result ?? event.activityTaskScheduledEventAttributes?.input;
        for (const payload of payloads?.payloads ?? []) {
          expect(new TextDecoder().decode(payload.data ?? undefined)).not.toContain(key);
        }
      }
    }
    expect(resolved).toEqual([key + "first", key + "second"]);
    expect(mock.vip.doStreamCalls).toHaveLength(2);
    expect(mock.model.doStreamCalls).toHaveLength(0);
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    rmSync(root, { recursive: true, force: true });
  }
});
