import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createChannelHandler } from "../src/channels/host.js";
import { serveChannels } from "../src/channels/server.js";
import {
  cancelTurn, endSession, getMessages, sendMessage, sessionWorkflowId, streamTurn, submitMessage, withdrawMessage,
  type SessionOutput,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { createTeveHttpClient } from "../src/http-client.js";
import { workflowBundlerOptions } from "../src/model-activity.js";
import type { SessionAuthContext } from "../src/channels/shims/channel.js";
import { Client as EveClient, SessionStore } from "../src/vendor/eve/client/index.js";
import type { SessionStreamEvent } from "../src/vendor/eve/protocol/session-event.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let server: Server;
let baseUrl: string;

const alice: SessionAuthContext = { authenticator: "test", principalId: "alice", principalType: "user", attributes: {} };
const bob: SessionAuthContext = { ...alice, principalId: "bob" };

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  process.env.TEVE_DEV = "1";
  root = copyFixture();
  writeFileSync(path.join(root, "agents/waiter/tools/hold.ts"), `
    import { existsSync } from "node:fs";
    import { setTimeout } from "node:timers/promises";
    export default {
      description: "Hold the turn until a file exists.",
      inputSchema: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
      async execute({ file }, { abortSignal }) {
        while (!existsSync(file)) await setTimeout(50, undefined, { signal: abortSignal });
        return "released";
      },
    };`);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  server = await serveChannels(createChannelHandler({ registry, client, devAgent: "waiter" }), 0, "127.0.0.1");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  delete process.env.TEVE_DEV;
  server?.close();
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function collect(stream: AsyncIterable<SessionOutput>) {
  const outputs: SessionOutput[] = [];
  for await (const output of stream) outputs.push(output);
  return outputs;
}

async function busy(session: string, auth?: SessionAuthContext) {
  const ref = { agent: "waiter", session };
  const file = path.join(root, `release-${session}`);
  await submitMessage(client, { ...ref, text: `call hold ${JSON.stringify({ file })}`, deliveryId: `${session}-first`, ...(auth && { auth }) });
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "tool.call");
  return {
    ref,
    release: () => writeFileSync(file, ""),
    queue: (text: string, extra: Partial<Parameters<typeof submitMessage>[1]> = {}) =>
      submitMessage(client, { ...ref, text, turnPolicy: "queue", deliveryId: randomUUID(), ...(auth && { auth }), ...extra }),
  };
}

const say = (session: string, text = "say settled") => collect(sendMessage(client, { agent: "waiter", session, text, turnPolicy: "queue" }));

const userTexts = async (session: string) =>
  (await getMessages(client, { agent: "waiter", session })).flatMap(({ role, content }) =>
    role === "user" ? [typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("")] : []);

test("a withdrawn message never runs, and the messages around it keep their order", async () => {
  const { ref, release, queue } = await busy("middle");
  await queue("say one");
  const { deliveryId } = await queue("say two");
  await queue("say three");
  expect(await withdrawMessage(client, { ...ref, deliveryId })).toEqual({ status: "withdrawn" });
  release();
  expect((await say("middle")).at(-1)).toMatchObject({ type: "turn.end" });
  expect((await userTexts("middle")).slice(1)).toEqual(["say one", "say three", "say settled"]);
});

test("withdrawing the only queued message leaves the session idle and usable", async () => {
  const { ref, release, queue } = await busy("only");
  const { deliveryId } = await queue("say never");
  expect(await withdrawMessage(client, { ...ref, deliveryId })).toEqual({ status: "withdrawn" });
  release();
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "turn.end");
  expect((await say("only")).at(-1)).toMatchObject({ type: "turn.end", text: "settled" });
  expect((await userTexts("only")).slice(1)).toEqual(["say settled"]);
});

test("an edit is a withdrawal and a new send", async () => {
  const { ref, release, queue } = await busy("edit");
  const { deliveryId } = await queue("say make it blue");
  await withdrawMessage(client, { ...ref, deliveryId });
  await queue("say make it green");
  release();
  await say("edit");
  expect((await userTexts("edit")).slice(1)).toEqual(["say make it green", "say settled"]);
});

test("a repeated withdrawal succeeds, and a resend of the withdrawn ID does not queue it again", async () => {
  const { ref, release, queue } = await busy("repeat");
  const { deliveryId } = await queue("say gone");
  expect(await withdrawMessage(client, { ...ref, deliveryId })).toEqual({ status: "withdrawn" });
  expect(await withdrawMessage(client, { ...ref, deliveryId })).toEqual({ status: "withdrawn" });
  await queue("say gone", { deliveryId });
  release();
  await say("repeat");
  expect((await userTexts("repeat")).slice(1)).toEqual(["say settled"]);
});

test("a reader retrying an already withdrawn admission sees its cancellation", async () => {
  const { ref, release, queue } = await busy("reader-retry");
  const { deliveryId } = await queue("say withdrawn");
  await withdrawMessage(client, { ...ref, deliveryId });
  release();
  await say(ref.session);
  const retry = sendMessage(client, {
    ...ref, deliveryId, text: "say withdrawn", turnPolicy: "queue", signal: AbortSignal.timeout(5_000),
  });
  expect(await collect(retry)).toEqual([{ type: "turn.cancelled", id: deliveryId }]);
});

test("withdrawal receipts survive unrelated admissions and stay scoped to the sender", async () => {
  const { ref, release, queue } = await busy("receipt", alice);
  try {
    const { deliveryId } = await queue("say withdrawn");
    const request = { ...ref, deliveryId, auth: alice };
    await withdrawMessage(client, request);
    for (let i = 0; i < 33; i++) await queue("say " + i);
    expect(await withdrawMessage(client, request)).toEqual({ status: "withdrawn" });
    for (const auth of [bob, { ...alice, subject: "someone-else" }, { ...alice, attributes: { org: "other" } }]) {
      await expect(withdrawMessage(client, { ...request, auth })).rejects.toMatchObject({
        cause: { message: "Only the sender can withdraw this message." },
      });
    }
  } finally {
    release();
  }
});

test("a message that started, finished or never existed is not queued", async () => {
  const { ref, release } = await busy("started");
  expect(await withdrawMessage(client, { ...ref, deliveryId: "started-first" })).toEqual({ status: "not_queued" });
  expect(await withdrawMessage(client, { ...ref, deliveryId: "unknown" })).toEqual({ status: "not_queued" });
  release();
  expect((await say("started")).at(-1)).toMatchObject({ type: "turn.end" });
  expect(await withdrawMessage(client, { ...ref, deliveryId: "started-first" })).toEqual({ status: "not_queued" });
});

test("only the sender withdraws a message, and a trusted server can without naming a caller", async () => {
  const { ref, release, queue } = await busy("owner", alice);
  const { deliveryId } = await queue("say mine");
  for (const auth of [bob, null, { ...alice, authenticator: "other" }]) {
    await expect(withdrawMessage(client, { ...ref, deliveryId, auth })).rejects.toMatchObject({
      cause: { message: "Only the sender can withdraw this message." },
    });
  }
  expect(await withdrawMessage(client, { ...ref, deliveryId, auth: alice })).toEqual({ status: "withdrawn" });
  const second = await queue("say mine too");
  expect(await withdrawMessage(client, { ...ref, deliveryId: second.deliveryId })).toEqual({ status: "withdrawn" });
  release();
  await say("owner");
  expect((await userTexts("owner")).slice(1)).toEqual(["say settled"]);
});

test("an idle message that waits for its own turn can be withdrawn", async () => {
  const { ref, release, queue } = await busy("idle");
  const { deliveryId } = await queue("say later", { turnPolicy: "idle" });
  expect(await withdrawMessage(client, { ...ref, deliveryId })).toEqual({ status: "withdrawn" });
  release();
  await say("idle");
  expect((await userTexts("idle")).slice(1)).toEqual(["say settled"]);
});

test("a sender that streams its message ends with turn.cancelled, without a deliveryId reader hanging", async () => {
  const { ref, release, queue } = await busy("sender");
  const deliveryId = randomUUID();
  const streaming = collect(sendMessage(client, { ...ref, text: "say streamed", turnPolicy: "queue", deliveryId }));
  await expect.poll(async () => (await withdrawMessage(client, { ...ref, deliveryId })).status).toBe("withdrawn");
  expect(await streaming).toEqual([expect.objectContaining({ type: "turn.cancelled" })]);

  const admitted = await queue("say admitted");
  const reading = collect(streamTurn(client, ref, 0, admitted.deliveryId));
  await withdrawMessage(client, { ...ref, deliveryId: admitted.deliveryId });
  expect(await reading).toEqual([{ type: "turn.cancelled", id: admitted.deliveryId }]);
  release();
  expect((await say("sender")).at(-1)).toMatchObject({ type: "turn.end" });
});

test("a cancel after a withdrawal starts no turn", async () => {
  const { ref, queue } = await busy("cancelled");
  const { deliveryId } = await queue("say never");
  await withdrawMessage(client, { ...ref, deliveryId });
  await cancelTurn(client, ref);
  await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "turn.cancelled");
  await say("cancelled");
  expect((await userTexts("cancelled")).filter((text) => text.includes("never"))).toEqual([]);
});

test("twenty messages withdrawn while the turn ends each run or are withdrawn, never both", async () => {
  const { ref, release, queue } = await busy("race");
  const ids = await Promise.all(Array.from({ length: 20 }, async (_, i) => ({ i, ...(await queue(`say race ${i}.`)) })));
  release();
  const results = await Promise.all(ids.map(async ({ i, deliveryId }) => ({ i, ...(await withdrawMessage(client, { ...ref, deliveryId })) })));
  await say("race");
  const ran = (await userTexts("race")).join("\n");
  for (const { i, status } of results) expect(ran.includes(`race ${i}.`), `${i} ${status}`).toBe(status === "not_queued");
}, 30_000);

test("a session with withdrawals replays", async () => {
  const history = await client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session: "middle" })).fetchHistory();
  await Worker.runReplayHistory({
    workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)), bundlerOptions: workflowBundlerOptions,
  }, history, "teve:waiter:middle");
}, 60_000);

test("an ended session refuses a withdrawal", async () => {
  const ref = { agent: "waiter", session: "ended" };
  await say("ended");
  await endSession(client, ref);
  await expect(withdrawMessage(client, { ...ref, deliveryId: "any" })).rejects.toThrow();
});

test("the HTTP client withdraws a message, and its stream settles the delivery", async () => {
  const eve = new EveClient({ baseUrl });
  const http = createTeveHttpClient({ baseUrl });
  const file = path.join(root, "release-http");
  const { session } = await eve.sessions.create({ message: `call hold ${JSON.stringify({ file })}` });
  const delivery = await session.send("say over http", { turnPolicy: "queue" });
  const reading = (async () => {
    const events: SessionStreamEvent[] = [];
    for await (const event of delivery.stream()) events.push(event);
    return events;
  })();
  expect(await http.withdrawMessage(session.id, delivery.deliveryId)).toEqual({ status: "withdrawn" });
  expect((await reading).at(-1)).toMatchObject({
    type: "delivery.settled", data: { deliveryId: delivery.deliveryId, outcome: "ignored", reason: "withdrawn" },
  });
  expect(await http.withdrawMessage(session.id, "unknown")).toEqual({ status: "not_queued" });
  for (const deliveryId of ["", "x".repeat(129), 7]) {
    await expect(http.withdrawMessage(session.id, deliveryId as string)).rejects.toMatchObject({ status: 400 });
  }
  await expect(http.withdrawMessage(`eve-${randomUUID()}`, "any")).rejects.toMatchObject({ status: 409 });
  writeFileSync(file, "");
  expect(await (await session.send("say after", { turnPolicy: "queue" })).result()).toMatchObject({ reply: "after" });
});

test("a chat drops the withdrawn message and keeps the others", async () => {
  const eve = new EveClient({ baseUrl });
  const file = path.join(root, "release-chat");
  const { session } = await eve.sessions.create({ message: `call hold ${JSON.stringify({ file })}` });
  const store = new SessionStore({ session });
  void store.resume().catch(() => undefined);
  const texts = () => store.snapshot.messages.flatMap(({ role, metadata, parts }) =>
    role === "user" ? [[metadata?.status, parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")]] : []);
  await expect.poll(() => store.snapshot.status).toBe("busy");
  const kept = await store.send({ message: "say kept", turnPolicy: "queue" });
  const gone = await store.send({ message: "say gone", turnPolicy: "queue" });
  await expect.poll(() => texts().slice(1)).toEqual([["submitted", "say kept"], ["submitted", "say gone"]]);
  await createTeveHttpClient({ baseUrl }).withdrawMessage(session.id, gone.deliveryId);
  await expect.poll(() => texts().slice(1)).toEqual([["submitted", "say kept"]]);
  writeFileSync(file, "");
  await expect.poll(() => texts().slice(1), { timeout: 10_000 }).toEqual([["complete", "say kept"]]);
  expect(kept.deliveryId).not.toBe(gone.deliveryId);
});
