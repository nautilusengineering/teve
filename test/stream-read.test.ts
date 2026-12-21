import { rmSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { Client, isGrpcCancelledError, isGrpcDeadlineError, QueryNotRegisteredError, WorkflowNotFoundError } from "@temporalio/client";
import { CancelledFailure } from "@temporalio/common";
import type { PollInput, PollResult } from "@temporalio/workflow-streams/workflow";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createActivities } from "../src/activities.js";
import {
  cancelTurn, endSession, type SendMessageOptions, type SessionOutput, sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { readSessionStream } from "../src/session-stream.js";
import { CANCEL_UPDATE, EVENTS_TOPIC, MESSAGE_SIGNAL, MESSAGE_UPDATE, type PublishedEvent, STREAM_ITEMS_QUERY } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

async function startWorker() {
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
}

async function stopWorker() {
  worker.shutdown();
  await running;
}

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  await startWorker();
});

afterAll(async () => {
  await stopWorker();
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

const acceptedUpdates = async (workflowId: string) => {
  const { events } = await client.workflow.getHandle(workflowId).fetchHistory();
  return (events ?? []).flatMap(({ workflowExecutionUpdateAcceptedEventAttributes: accepted }) =>
    accepted?.acceptedRequest?.input?.name ? [accepted.acceptedRequest.input.name] : []);
};

const turn = async (ref: { agent: string; session: string }, text: string, options: Partial<SendMessageOptions> = {}, by = client) => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(by, { ...ref, ...options, text })) outputs.push(output);
  return outputs;
};

const throughTurnEnd = async function* (items: AsyncIterable<{ topic: string; data: unknown; offset: number }>) {
  for await (const item of items) {
    yield item;
    if ((item.data as PublishedEvent).type === "turn.end") return;
  }
};

const readAll = async (items: AsyncIterable<{ topic: string; data: unknown; offset: number }>) => {
  const read: { topic: string; data: unknown; offset: number }[] = [];
  for await (const item of items) read.push(item);
  return read;
};

test("a reader follows a long streamed turn without spending the session's Updates", async () => {
  const ref = { agent: "echo", session: "long-stream" };
  const deltas: string[] = [];
  const events: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text: "hang" })) {
    if (output.type !== "text.delta") events.push(output);
    else if (deltas.push(output.text) === 40) expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  }

  expect(deltas.length).toBeGreaterThanOrEqual(40);
  expect(new Set(deltas)).toEqual(new Set(["still thinking "]));
  expect(events.at(-1)).toMatchObject({ type: "turn.cancelled" });
  expect(await acceptedUpdates(sessionWorkflowId(ref))).toEqual([MESSAGE_UPDATE, CANCEL_UPDATE]);
  await endSession(client, ref);
});

test("a reader stops when its session ends, and a reader of an ended session reads its stream", async () => {
  const ref = { agent: "echo", session: "ends" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, "hello");
  const attached = readAll(readSessionStream(client, workflowId, [EVENTS_TOPIC], 0));
  await endSession(client, ref);
  expect((await client.workflow.getHandle(workflowId).describe()).status.name).not.toBe("RUNNING");

  const afterwards = await readAll(readSessionStream(client, workflowId, [EVENTS_TOPIC], 0));
  expect(await attached).toEqual(afterwards);
  expect(afterwards.map(({ data }) => (data as PublishedEvent).type)).toEqual(["message.user", "turn.end"]);
});

test("a reader pages through a stream larger than one Query result", async () => {
  const ref = { agent: "echo", session: "large" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, `say ${"x".repeat(150_000)}`);

  const first = await client.workflow.getHandle(workflowId)
    .query<PollResult, [PollInput]>(STREAM_ITEMS_QUERY, { topics: [], from_offset: 0 });
  expect(first.more_ready).toBe(true);
  const read = await readAll(throughTurnEnd(readSessionStream(client, workflowId, [], 0)));
  expect(read.map(({ offset }) => offset)).toEqual(read.map((_, index) => index));
  expect(read.length).toBeGreaterThan(first.items.length);
  await endSession(client, ref);
});

const failingStreamItems = (message: string) => new Client({
  connection: environment.connection,
  namespace: environment.namespace,
  interceptors: { workflow: [{
    async query(input, next) {
      if (input.queryType === STREAM_ITEMS_QUERY) throw new QueryNotRegisteredError(message, 3);
      return await next(input);
    },
  }] },
});

test("a reader throws, and keeps the session's Updates, when the streamItems Query fails", async () => {
  const ref = { agent: "echo", session: "failing-query" };
  await turn(ref, "hello");
  for (const message of [
    `Workflow did not register a handler for ${STREAM_ITEMS_QUERY}. Registered queries: [events]`,
    "Cannot read properties of undefined (reading 'slice')",
  ]) {
    const failing = failingStreamItems(message);
    const reader = readSessionStream(failing, sessionWorkflowId(ref), [EVENTS_TOPIC], 0);
    await expect(reader.next()).rejects.toThrow(message);
  }
  expect(await acceptedUpdates(sessionWorkflowId(ref))).toEqual([MESSAGE_UPDATE]);
  await endSession(client, ref);
});

test("a reader waits for a worker that is down longer than a Query's deadline", async () => {
  const ref = { agent: "echo", session: "worker-down" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, "first");
  // No worker answers a Query while the worker is down, so the Query fails at its deadline. This one is 1 s. The
  // server ends a call at its deadline with CANCELLED when its own timer fires before the client's.
  const unanswered: unknown[] = [];
  const impatient = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      async query(input, next) {
        try {
          return await environment.connection.withDeadline(Date.now() + 1_000, () => next(input));
        } catch (error) {
          unanswered.push(error);
          throw error;
        }
      },
    }] },
  });
  const read = readAll(throughTurnEnd(readSessionStream(impatient, workflowId, [EVENTS_TOPIC], await sessionStreamOffset(client, ref))));

  await stopWorker();
  try {
    await client.workflow.getHandle(workflowId).signal(MESSAGE_SIGNAL, "are you there?");
    await expect.poll(() => unanswered.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  } finally {
    await startWorker();
  }

  expect((await read).map(({ data }) => (data as PublishedEvent).type)).toEqual(["message.user", "turn.end"]);
  expect(unanswered.every((error) => isGrpcDeadlineError(error) || isGrpcCancelledError(error))).toBe(true);
  await endSession(client, ref);
});

test("a send that the session refuses stops its reader", async () => {
  const ref = { agent: "echo", session: "refused" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, "hello");
  const describes: string[] = [];
  const recording = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      describe(input, next) {
        describes.push(input.workflowExecution.workflowId);
        return next(input);
      },
    }] },
  });
  const described = () => describes.filter((id) => id === workflowId).length;

  await expect(turn(ref, "look", { files: [{ url: "not a url", mediaType: "image/png" }] }, recording))
    .rejects.toThrow("A file of a message needs a `url`");
  await setTimeout(500);
  const afterRefusal = described();
  await setTimeout(2_000);

  expect(described()).toBe(afterRefusal);
  await endSession(client, ref);
});

test("an aborted signal rejects a reader that has no output, and its message still runs", async () => {
  const ref = { agent: "echo", session: "reader-signal" };
  const hanging = sendMessage(client, { ...ref, text: "hang" });
  await hanging.next();
  const offset = await sessionStreamOffset(client, ref);

  const started = Date.now();
  await expect(turn(ref, "later", { deliveryId: "later", turnPolicy: "queue", signal: AbortSignal.timeout(500) }))
    .rejects.toThrow(expect.objectContaining({ name: "TimeoutError" }));
  expect(Date.now() - started).toBeLessThan(5_000);

  expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  const outputs: SessionOutput[] = [];
  for await (const output of streamTurn(client, ref, offset, "later")) outputs.push(output);
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: "You said: later" });
  await hanging.return(undefined);

  const idle = streamTurn(client, ref, await sessionStreamOffset(client, ref), undefined, { signal: AbortSignal.timeout(500) });
  await expect(idle.next()).rejects.toThrow(expect.objectContaining({ name: "TimeoutError" }));
  await endSession(client, ref);
});

test("a signal that aborted before the send stops the message", async () => {
  const ref = { agent: "echo", session: "never-sent" };
  await expect(turn(ref, "hello", { signal: AbortSignal.abort(new Error("Left the page")) })).rejects.toThrow("Left the page");
  await expect(client.workflow.getHandle(sessionWorkflowId(ref)).describe()).rejects.toThrow(WorkflowNotFoundError);
});

test("a reader reads what lands after the worker answered its Query, also when the session ends then", async () => {
  const ref = { agent: "echo", session: "landed" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, "first");
  // The worker answers the reader's second Query, which follows a description, with an empty page. Before the
  // reader has that page, a turn runs and the session ends, so the next description counts history the page missed.
  let queries = 0;
  const late = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      async query(input, next) {
        const page = await next(input);
        if (input.queryType === STREAM_ITEMS_QUERY && ++queries === 2) {
          expect((page as PollResult).items).toEqual([]);
          await turn(ref, "second");
          await endSession(client, ref);
        }
        return page;
      },
    }] },
  });

  const read = await readAll(readSessionStream(late, workflowId, [EVENTS_TOPIC], await sessionStreamOffset(client, ref)));
  expect(read.map(({ data }) => data)).toMatchObject([
    { type: "message.user", text: "second" },
    { type: "turn.end", text: "You said: second" },
  ]);
});

test("a cancelled channel delivery stops reading its session", async () => {
  const ref = { agent: "echo", session: "delivery-cancelled" };
  const workflowId = sessionWorkflowId(ref);
  await turn(ref, "hello");
  const reads: string[] = [];
  const recording = new Client({
    connection: environment.connection,
    namespace: environment.namespace,
    interceptors: { workflow: [{
      describe(input, next) {
        reads.push("describe");
        return next(input);
      },
      query(input, next) {
        reads.push(input.queryType);
        return next(input);
      },
    }] },
  });
  const delivery = new MockActivityEnvironment({}, { logger: new DefaultLogger("ERROR"), client: recording });
  const delivering = delivery.run(createActivities(registry).deliverToChannel, {
    agent: "echo", sessionId: workflowId, turnId: "quiet", channel: { name: "files", offset: await sessionStreamOffset(client, ref) },
  });
  await expect.poll(() => reads.filter((read) => read === "describe").length).toBeGreaterThanOrEqual(2);

  delivery.cancel();
  await expect(delivering).rejects.toThrow(CancelledFailure);
  const afterCancel = reads.length;
  await setTimeout(2_000);

  expect(reads.length).toBe(afterCancel);
  await endSession(client, ref);
});
