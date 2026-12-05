import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const built = <T>(file: string) => import(new URL(`../dist/${file}`, import.meta.url).href) as Promise<T>;
const { endSession, sessionWorkflowId } = await built<typeof import("../src/client.js")>("client.js");
const { temporalCliPath } = await built<typeof import("../src/connect.js")>("connect.js");
const { AgentRegistry, createChannelHandler, createTeveWorker, serveChannels } =
  await built<typeof import("../src/worker.js")>("worker.js");

const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  writeFileSync(path.join(root, "tsconfig.json"), "{}\n");
  cpSync(path.join(import.meta.dirname, "fixtures/channels/a2a.ts"), path.join(root, "agents/waiter/channels/a2a.ts"));
  mkdirSync(path.join(root, "agents/waiter/skills"));
  writeFileSync(path.join(root, "agents/waiter/skills/colors.md"), "---\ndescription: How to choose a color.\n---\nAsk first.\n");
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  server = await serveChannels(createChannelHandler({ registry, client: environment.client }), 0, "127.0.0.1");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

interface Part {
  text?: string;
  mediaType?: string;
}
interface TaskMessage {
  messageId: string;
  role: string;
  parts: Part[];
}
interface Task {
  id: string;
  contextId: string;
  status: { state: string; message?: TaskMessage; timestamp?: string };
  artifacts?: { name: string; parts: Part[] }[];
  history?: TaskMessage[];
}
interface Answer<T> {
  result?: T;
  error?: { code: number; message: string };
}

const post = (method: string, params: unknown, caller = "alice") =>
  fetch(`${baseUrl}/eve/v1/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0", authorization: `Bearer ${caller}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

const call = async <T>(method: string, params: unknown, caller?: string) =>
  (await (await post(method, params, caller)).json()) as Answer<T>;

const message = (text: string, ids: { contextId?: string; taskId?: string; messageId?: string } = {}) => ({
  message: { messageId: randomUUID(), role: "ROLE_USER", parts: [{ text }], ...ids },
});

const send = async (text: string, ids?: Parameters<typeof message>[1], caller?: string) => {
  const answer = await call<{ task: Task }>("SendMessage", message(text, ids), caller);
  expect(answer.error).toBeUndefined();
  return (answer.result as { task: Task }).task;
};

const replyOf = (task: Task) => task.artifacts?.flatMap((artifact) => artifact.parts.map((part) => part.text)).join("");

const colors = {
  question: "Which color?",
  options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ],
};
const askColors = `call ask_question ${JSON.stringify(colors)}`;

test("the Agent Card is public and describes the agent and its endpoint", async () => {
  const response = await fetch(`${baseUrl}/.well-known/agent-card.json`);
  const { version } = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8")) as { version: string };

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    name: "waiter",
    description: "Asks before it acts.",
    version,
    capabilities: { streaming: true, pushNotifications: false },
    skills: [{ id: "colors", name: "colors", description: "How to choose a color." }],
    supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: `${baseUrl}/eve/v1/a2a` }],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "Bearer" } } },
  });
});

test("a caller that the channel's auth does not accept gets a 401", async () => {
  const response = await fetch(`${baseUrl}/eve/v1/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: message("hello") }),
  });

  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toBe("Bearer");
});

test("SendMessage runs a turn and returns the finished task with the reply as its artifact", async () => {
  const task = await send("hello");

  expect(task.status.state).toBe("TASK_STATE_COMPLETED");
  expect(task.contextId).toMatch(/^a2a-/);
  expect(replyOf(task)).toBe("You said: hello");
  expect(task.history).toMatchObject([{ role: "ROLE_USER", parts: [{ text: "hello" }] }]);

  const handle = environment.client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session: task.contextId }));
  expect((await handle.describe()).status.name).toBe("RUNNING");

  const read = await call<Task>("GetTask", { id: task.id });
  expect(read.result).toMatchObject({ id: task.id, contextId: task.contextId, status: { state: "TASK_STATE_COMPLETED" } });
  expect(read.result?.status.timestamp).toBe(task.status.timestamp);
});

test("a file of a message reaches the model by its https URL, and a file that came as bytes becomes a note", async () => {
  const sent = await call<{ task: Task }>("SendMessage", {
    message: {
      messageId: randomUUID(),
      role: "ROLE_USER",
      parts: [
        { text: "read these" },
        { url: "https://example.com/report.pdf", mediaType: "application/pdf", filename: "report.pdf" },
        { raw: Buffer.from("hello").toString("base64"), mediaType: "text/plain", filename: "note.txt" },
      ],
    },
  });
  expect(sent.result?.task.status.state).toBe("TASK_STATE_COMPLETED");

  const content = (mock.model.doStreamCalls.at(-1)?.prompt ?? []).flatMap((entry) => (entry.role === "user" ? entry.content : []));
  expect(content.at(-2)).toEqual({
    type: "text",
    text: "read these\nThe file note.txt was not passed on. teve takes a file by reference only.",
  });
  expect(content.at(-1)).toMatchObject({ type: "file", mediaType: "application/pdf", filename: "report.pdf", data: { type: "url" } });
});

test("a second message in a context is a second task, and ListTasks lists both", async () => {
  const first = await send("one");
  const second = await send("two", { contextId: first.contextId });

  expect(second.contextId).toBe(first.contextId);
  expect(second.id).not.toBe(first.id);
  expect(replyOf(second)).toBe("You said: two");

  const listed = await call<{ tasks: Task[]; totalSize: number }>("ListTasks", { contextId: first.contextId });
  expect(listed.result?.totalSize).toBe(2);
  expect(listed.result?.tasks.map((task) => task.id)).toEqual([second.id, first.id]);

  const page = await call<{ tasks: Task[]; nextPageToken: string }>("ListTasks", { contextId: first.contextId, pageSize: 1 });
  expect(page.result?.tasks.map((task) => task.id)).toEqual([second.id]);
  const rest = await call<{ tasks: Task[]; nextPageToken: string }>("ListTasks", {
    contextId: first.contextId,
    pageSize: 1,
    pageToken: page.result?.nextPageToken,
  });
  expect(rest.result?.tasks.map((task) => task.id)).toEqual([first.id]);
  expect(rest.result?.nextPageToken).toBe("");
});

test("a message that a caller sends twice is one task and one turn", async () => {
  const messageId = randomUUID();
  const calls = mock.model.doStreamCalls.length;

  const first = await send("once", { messageId });
  const again = await send("once", { messageId });

  expect(again.id).toBe(first.id);
  expect(again.contextId).toBe(first.contextId);
  expect(mock.model.doStreamCalls.length).toBe(calls + 1);
});

test("a context belongs to the caller that started it", async () => {
  const task = await send("mine");

  const notFound = { code: -32001, message: "Task not found." };
  expect((await call("GetTask", { id: task.id }, "bob")).error).toMatchObject(notFound);
  expect((await call("CancelTask", { id: task.id }, "bob")).error).toMatchObject(notFound);
  expect((await call("SubscribeToTask", { id: task.id }, "bob")).error).toMatchObject(notFound);
  expect((await call("SendMessage", message("more", { taskId: task.id }), "bob")).error).toMatchObject(notFound);
  expect((await call<{ tasks: Task[] }>("ListTasks", { contextId: task.contextId }, "bob")).result?.tasks).toEqual([]);

  const sent = await call("SendMessage", message("yours?", { contextId: task.contextId }), "bob");
  expect(sent.error).toMatchObject({ code: -32602, message: "Unknown contextId." });

  const other = await call("SendMessage", message("hello", { contextId: "chat:test:t-1" }));
  expect(other.error).toMatchObject({ code: -32602, message: "Unknown contextId." });
});

test("a question makes the task wait for input, and a message with the task's ID answers it", async () => {
  const asked = await send(askColors);

  expect(asked.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
  const prompt = asked.status.message?.parts[0]?.text ?? "";
  expect(prompt).toContain("Which color?");
  expect(prompt).toContain("Blue");

  const busy = await call("SendMessage", message("another", { contextId: asked.contextId }));
  expect(busy.error).toMatchObject({ code: -32004 });

  const answered = await send("2", { taskId: asked.id });

  expect(answered.id).toBe(asked.id);
  expect(answered.status.state).toBe("TASK_STATE_COMPLETED");
  expect(replyOf(answered)).toBe('Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}');
  expect(answered.history?.map((entry) => entry.parts[0]?.text)).toEqual([askColors, "Blue"]);

  const listed = await call<{ tasks: Task[] }>("ListTasks", { contextId: asked.contextId });
  expect(listed.result?.tasks.map((task) => task.id)).toEqual([asked.id]);
});

test("SendStreamingMessage streams the task while it works, then its reply and its last status", async () => {
  const response = await post("SendStreamingMessage", message('call sleep {"seconds":1}'));
  expect(response.headers.get("content-type")).toBe("text/event-stream");

  type Streamed = Record<string, { status?: { state: string } }>;
  const events = (await response.text())
    .split("\n\n")
    .filter((block) => block.startsWith("data: "))
    .map((block) => (JSON.parse(block.slice("data: ".length)) as { result: Streamed }).result);

  expect(events[0]).toMatchObject({ task: { status: { state: "TASK_STATE_WORKING" } } });
  expect(events.at(-2)).toMatchObject({
    artifactUpdate: { lastChunk: true, artifact: { parts: [{ text: expect.stringContaining('"waitedSeconds":1') }] } },
  });
  expect(events.at(-1)).toMatchObject({ statusUpdate: { status: { state: "TASK_STATE_COMPLETED" } } });
});

test("SubscribeToTask refuses a task that has ended", async () => {
  const task = await send("quick");

  const response = await post("SubscribeToTask", { id: task.id });

  expect(((await response.json()) as Answer<unknown>).error).toMatchObject({ code: -32004, message: "Task is already terminal." });
});

test("no read of a context is a Temporal Update, also when it waits for the task", async () => {
  const task = await send('call sleep {"seconds":1}');
  await (await post("SendStreamingMessage", message('call sleep {"seconds":1}', { contextId: task.contextId }))).text();
  for (let read = 0; read < 5; read++) await call("GetTask", { id: task.id });
  await call("ListTasks", { contextId: task.contextId });

  const handle = environment.client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session: task.contextId }));
  const updates = ((await handle.fetchHistory()).events ?? []).flatMap((event) => {
    const name = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.name;
    return name ? [name] : [];
  });
  expect(updates).toEqual(["sendMessage", "sendMessage"]);
});

test("a message with the ID of a task that works joins the task's turn", async () => {
  const started = await call<{ task: Task }>("SendMessage", {
    ...message('call sleep {"seconds":30}'),
    configuration: { returnImmediately: true },
  });
  const working = (started.result as { task: Task }).task;
  await expect
    .poll(async () => (await call<Task>("GetTask", { id: working.id })).result?.status.state)
    .toBe("TASK_STATE_WORKING");

  const joined = await send("stop waiting", { taskId: working.id });

  expect(joined.id).toBe(working.id);
  expect(joined.status.state).toBe("TASK_STATE_COMPLETED");
  expect(replyOf(joined)).toBe("You said: stop waiting");
  expect(joined.history?.map((entry) => entry.parts[0]?.text)).toEqual(['call sleep {"seconds":30}', "stop waiting"]);
});

test("CancelTask stops a task that works, and the context takes the next message", async () => {
  const started = await call<{ task: Task }>("SendMessage", {
    ...message('call sleep {"seconds":600}'),
    configuration: { returnImmediately: true },
  });
  const working = (started.result as { task: Task }).task;
  await expect
    .poll(async () => (await call<Task>("GetTask", { id: working.id })).result?.status.state)
    .toBe("TASK_STATE_WORKING");

  const cancelled = await call<Task>("CancelTask", { id: working.id });

  expect(cancelled.error).toBeUndefined();
  expect(cancelled.result).toMatchObject({ id: working.id, status: { state: "TASK_STATE_CANCELED" } });
  expect((await call("CancelTask", { id: working.id })).error).toMatchObject({ code: -32002 });

  const next = await send("after the cancel", { contextId: working.contextId });
  expect(next.id).not.toBe(working.id);
  expect(replyOf(next)).toBe("You said: after the cancel");
});

test("CancelTask stops a task whose model call runs, within a few seconds", async () => {
  const started = await call<{ task: Task }>("SendMessage", { ...message("hang"), configuration: { returnImmediately: true } });
  const working = (started.result as { task: Task }).task;
  await expect
    .poll(async () => (await call<Task>("GetTask", { id: working.id })).result?.status.state)
    .toBe("TASK_STATE_WORKING");

  const cancelled = await call<Task>("CancelTask", { id: working.id });
  expect(cancelled.error).toBeUndefined();

  await expect
    .poll(async () => (await call<Task>("GetTask", { id: working.id })).result?.status.state, { timeout: 15_000 })
    .toBe("TASK_STATE_CANCELED");
});

test("CancelTask stops a task that waits for input", async () => {
  const asked = await send(askColors);
  expect(asked.status.state).toBe("TASK_STATE_INPUT_REQUIRED");

  const cancelled = await call<Task>("CancelTask", { id: asked.id });

  expect(cancelled.result).toMatchObject({ id: asked.id, status: { state: "TASK_STATE_CANCELED" } });
  const late = await call("SendMessage", message("Blue", { taskId: asked.id }));
  expect(late.error).toMatchObject({ code: -32004 });
});

test("a context whose session ended keeps its finished task, and takes no new message", async () => {
  const task = await send("last words");
  await endSession(environment.client, { agent: "waiter", session: task.contextId });

  const read = await call<Task>("GetTask", { id: task.id });
  expect(read.result).toMatchObject({ id: task.id, status: { state: "TASK_STATE_COMPLETED" } });
  expect(replyOf(read.result as Task)).toBe("You said: last words");

  const sent = await call("SendMessage", message("more", { contextId: task.contextId }));
  expect(sent.error?.code).toBe(-32004);
  expect(sent.error?.message).toContain("This context has ended");
});

test("a request without A2A-Version: 1.0 is refused", async () => {
  const response = await fetch(`${baseUrl}/eve/v1/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer alice" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: message("hello") }),
  });

  expect(((await response.json()) as Answer<unknown>).error).toMatchObject({ code: -32009 });
});
