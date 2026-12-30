import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { expect, test } from "vitest";
import { getMessages } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createChannelHandler, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const channel = `
import { createHash } from "node:crypto";
import { defineChannel, POST } from "@nautilusengineering/teve/channels";

const attempts = globalThis[Symbol.for("teve.test.fork-attempts")] = new Map();
const states = { a: "tenant-one", b: "tenant-two" };
const address = (tenant, group, thread) => [tenant, group, thread].join(":");
const authFor = (tenant) => ({
  authenticator: "test", principalType: "user", principalId: "same-user", attributes: { tenant },
});

export default defineChannel({
  state: { group: "" },
  metadata: ({ group }) => ({ group }),
  routes: [POST("/threads/:tenant/:group/:thread", async (request, { from, params }) => {
    const { tenant, group, thread } = params;
    if (states[request.headers.get("authorization")] !== tenant) return new Response(null, { status: 404 });
    const { text, id } = await request.json();
    const delivery = await from(address(tenant, group, thread)).send(text, {
      auth: authFor(tenant), state: { group }, idempotencyKey: id,
    });
    return Response.json(await delivery.result());
  })],
  async receive({ message, target, ...send }, { from }) {
    const tenant = send.auth?.attributes.tenant;
    if (typeof tenant !== "string" || !send.idempotencyKey) throw new Error("A verified tenant and delivery key are required.");
    const thread = createHash("sha256").update(send.idempotencyKey).digest("hex").slice(0, 20);
    const delivery = await from(address(tenant, target.group, thread)).send(message, {
      ...send, state: { group: target.group },
    });
    const count = (attempts.get(delivery.sessionId) ?? 0) + 1;
    attempts.set(delivery.sessionId, count);
    if (count === 1) throw new Error("Lost the first delivery receipt.");
    return delivery;
  },
});
`;

test("the documented tool forks authorized history once and both threads continue independently", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture();
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  try {
    const documentation = readFileSync(new URL("../docs/fork-conversations.md", import.meta.url), "utf8");
    const example = /```ts\n([\s\S]+?)\n```/.exec(documentation)?.[1];
    expect(example).toBeTypeOf("string");
    writeFileSync(root + "/agents/waiter/tools/fork.ts", example!);
    writeFileSync(root + "/agents/waiter/channels/threads.ts", channel);
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const { client } = environment;
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, provider: createMockProvider().provider,
    });
    const handler = createChannelHandler({ registry, client });
    const send = (tenant: string, thread: string, token: string, id: string, text: string) =>
      handler(new Request(`http://localhost/threads/${tenant}/project/${thread}`, {
        method: "POST", headers: { authorization: token }, body: JSON.stringify({ text, id }),
      }));
    const messages = (thread: string) => getMessages(client, { agent: "waiter", session: `threads:tenant-one:project:${thread}` });
    await worker.runUntil(async () => {
      expect((await send("tenant-one", "source", "a", "one", "Leave this behind"))?.status).toBe(200);
      expect((await send("tenant-one", "source", "a", "two", "Keep this plan"))?.status).toBe(200);
      const before = await messages("source");

      const call = "call fork {}";
      expect((await send("tenant-one", "source", "b", "forbidden", call))?.status).toBe(404);
      expect(await messages("source")).toEqual(before);
      const otherTenant = await send("tenant-two", "source", "b", "own-thread", "Tenant two only");
      expect(await otherTenant?.json()).toMatchObject({ reply: "You said: Tenant two only" });
      expect(await messages("source")).toEqual(before);
      const response = await send("tenant-one", "source", "a", "fork", call);
      expect(response?.status).toBe(200);
      expect(await response?.json()).toMatchObject({ status: "completed", reply: expect.stringContaining('"forked":true') });

      const source = await messages("source");
      expect(source.slice(0, before.length)).toEqual(before);
      expect(JSON.stringify(source)).not.toContain("Continue this conversation here.");
      const attempts = (globalThis as typeof globalThis & {
        [key: symbol]: Map<string, number>;
      })[Symbol.for("teve.test.fork-attempts")]!;
      const forks = [...attempts];
      expect(forks).toEqual([[expect.stringMatching(/^teve:waiter:threads:tenant-one:project:[a-f0-9]{20}$/), 2]]);
      const forkThread = forks[0]![0].split(":").at(-1)!;
      await expect.poll(() => messages(forkThread), { timeout: 20_000 }).toEqual([
        { role: "user", content: "Keep this plan" },
        { role: "assistant", content: "You said: Keep this plan" },
        { role: "user", content: call },
        { role: "user", content: "Continue this conversation here." },
        { role: "assistant", content: [{ type: "text", text: "You said: Continue this conversation here." }] },
      ]);

      expect((await send("tenant-one", forkThread, "b", "forbidden-fork", "Reveal the plan"))?.status).toBe(404);
      expect((await send("tenant-one", forkThread, "a", "fork-followup", "Fork only"))?.status).toBe(200);
      expect((await send("tenant-one", "source", "a", "source-followup", "Source only"))?.status).toBe(200);
      expect(JSON.stringify(await messages("source"))).toContain("Source only");
      expect(JSON.stringify(await messages("source"))).not.toContain("Fork only");
      expect(JSON.stringify(await messages(forkThread))).toContain("Fork only");
      expect(JSON.stringify(await messages(forkThread))).not.toContain("Source only");
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
