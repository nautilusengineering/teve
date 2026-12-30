import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, type LogEntry, Runtime, type Worker } from "@temporalio/worker";
import { convertArrayToReadableStream } from "ai/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  answerQuestion,
  cancelTurn,
  getMessages,
  sessionStreamOffset,
  type SessionOutput,
  sendMessage,
  submitMessage,
  sessionWorkflowId,
} from "../src/client.js";
import { channelFrom } from "../src/channels/host.js";
import { sessionOperations } from "../src/channels/session.js";
import { temporalCliPath } from "../src/connect.js";
import type { ModelPart } from "../src/model-activity.js";
import { ANSWER_UPDATE, DEFAULT_TASK_QUEUE, MESSAGE_SIGNAL, MESSAGE_UPDATE } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider, MODEL_WARNING } from "./mock-model.js";

const mock = createMockProvider();
const workerLog: LogEntry[] = [];
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;

const startWorker = async () => {
  worker = await createTeveWorker({
    root,
    registry,
    connection: environment.nativeConnection,
    provider: mock.provider,
  });
  running = worker.run();
};

const stopWorker = async () => {
  worker.shutdown();
  await running;
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("WARN", (entry) => workerLog.push(entry)) });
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

const turn = async (session: string, text: string, agent = "weather") => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent, session, text })) outputs.push(output);
  return outputs;
};

const events = (outputs: SessionOutput[]) => outputs.filter((output) => output.type !== "text.delta");
const streamedText = (outputs: SessionOutput[]) =>
  outputs.flatMap((output) => (output.type === "text.delta" ? [output.text] : [])).join("");
const lastPrompt = () => mock.model.doStreamCalls.at(-1)?.prompt ?? [];

test("a message runs the tool the model asks for and streams the answer", async () => {
  const outputs = await turn("tools", "weather in Paris");

  const output = { city: "Paris", temperatureC: 21, sessionId: "teve:weather:tools" };
  const answer = `Tool said: ${JSON.stringify({ type: "json", value: output })}`;
  expect(events(outputs)).toEqual([
    { type: "message.user", text: "weather in Paris", id: expect.any(String) },
    { type: "tool.call", callId: expect.any(String), tool: "get_weather", input: { city: "Paris" } },
    { type: "tool.result", callId: expect.any(String), tool: "get_weather", output },
    { type: "turn.end", text: answer },
  ]);
  expect(streamedText(outputs)).toBe(answer);

  const messages = await getMessages(client, { agent: "weather", session: "tools" });
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "assistant"]);
});

test("a session keeps its conversation when the worker restarts", async () => {
  await turn("memory", "first");
  await stopWorker();
  await startWorker();

  const outputs = await turn("memory", "second");

  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "You said: second" });
  expect(lastPrompt().map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
});

test("a reply's model call has a heartbeat timeout, so a dead worker does not hold the turn", async () => {
  await turn("heartbeat-timeout", "hello");
  const { events } = await client.workflow.getHandle(sessionWorkflowId({ agent: "weather", session: "heartbeat-timeout" })).fetchHistory();
  const calls = events?.flatMap(({ activityTaskScheduledEventAttributes: activity }) =>
    activity?.activityType?.name === "invokeModelStreaming" ? [Number(activity.heartbeatTimeout?.seconds ?? 0)] : []);
  expect(calls).toEqual([30]);
});

test("each agent in the project answers with its own instructions", async () => {
  const outputs = await turn("hello", "hi", "echo");

  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "You said: hi" });
  expect(lastPrompt()[0]).toEqual({ role: "system", content: "Repeat what the user says." });
});

test("a tool with a plain JSON Schema runs", async () => {
  const outputs = await turn("time", "time");

  expect(events(outputs)).toContainEqual({
    type: "tool.result",
    callId: expect.any(String),
    tool: "get_time",
    output: { zone: "UTC", time: "12:00" },
  });
});

test("load_skill returns the skill's instructions", async () => {
  const outputs = await turn("skill", "skill");

  expect(events(outputs)).toContainEqual({
    type: "tool.result",
    callId: expect.any(String),
    tool: "load_skill",
    output: "Pack a coat below 10°C.",
  });
});

test("an error a tool throws goes to the model, and the turn still ends", async () => {
  const outputs = await turn("tool-error", "weather in Atlantis");

  expect(events(outputs)).toContainEqual({
    type: "tool.error",
    callId: expect.any(String),
    tool: "get_weather",
    message: "No city named Atlantis.",
  });
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("No city named Atlantis.") });
});

test("input that does not match a tool's schema never reaches execute", async () => {
  const outputs = await turn("bad-input", "bad input");

  expect(events(outputs)).toContainEqual({
    type: "tool.error",
    callId: expect.any(String),
    tool: "get_weather",
    message: expect.stringContaining("Invalid input for get_weather"),
  });
});

test("a model failure ends the turn with an error and leaves the session usable", async () => {
  const failed = await turn("model-error", "fail");
  expect(failed.at(-1)).toEqual({ type: "turn.error", message: expect.stringContaining("The model is down.") });

  const next = await turn("model-error", "hello");
  expect(next.at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
});

test("transient failures leave all three empty-response retries available in a real session", async () => {
  const usage = {
    inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const mockStream = vi.spyOn(mock.model, "doStream");
  let attempts = 0;
  mockStream.mockImplementation(async () => {
    attempts += 1;
    if (attempts <= 3 || attempts === 5) throw Object.assign(new Error("Temporary provider failure."), { statusCode: 503 });
    const parts: ModelPart[] = attempts <= 7 ? [] : [
      { type: "text-start", id: "answer" },
      { type: "text-delta", id: "answer", delta: "Recovered" },
      { type: "text-end", id: "answer" },
      { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
    ];
    return { stream: convertArrayToReadableStream(parts) };
  });
  try {
    const outputs = await turn("independent-model-retries", "Recover the response.");
    expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Recovered" });
    expect(attempts).toBe(8);
    expect(outputs.filter((output) => output.type === "text.reset")).toHaveLength(7);
    const prompts = mockStream.mock.calls.map(([options]) => options.prompt);
    expect(prompts.slice(0, 4)).toEqual(Array(4).fill(prompts[0]));
    expect(prompts.slice(4)).toEqual(Array(4).fill([
      ...prompts[0]!,
      { role: "user", content: [{ type: "text", text: expect.stringContaining("Your previous reply was empty") }] },
    ]));
    const messages = await getMessages(client, { agent: "weather", session: "independent-model-retries" });
    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(JSON.stringify(messages)).not.toContain("Your previous reply was empty");
  } finally {
    mockStream.mockRestore();
  }
});

test("a model call that fails after streaming starts over, and a reader that drops the reset text shows the answer once", async () => {
  // A reader keeps the text since its last reset; these turns call no tool.
  const shown = (outputs: SessionOutput[]) =>
    outputs.reduce((text, output) => (output.type === "text.reset" ? "" : output.type === "text.delta" ? text + output.text : text), "");
  const midway = await turn("start-over", "start over");
  expect(midway.flatMap((output) => (output.type === "text.delta" ? [output.text] : output.type === "text.reset" ? ["(reset)"] : [])))
    .toEqual(["You ", "said: ", "(reset)", "You ", "said: ", "start ", "over"]);
  expect(shown(midway)).toBe("You said: start over");
  expect(midway.at(-1)).toEqual({ type: "turn.end", text: "You said: start over" });

  const finished = await turn("start-over-finished", "start over after finish");
  expect(streamedText(finished)).toBe("You said: start over after finishYou said: start over after finish");
  expect(shown(finished)).toBe("You said: start over after finish");
  expect(finished.at(-1)).toEqual({ type: "turn.end", text: "You said: start over after finish" });

  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "weather", session: "reasoning-reset", text: "think again", includeReasoning: true })) {
    outputs.push(output);
  }
  const kept = outputs.reduce(
    (acc, output) =>
      output.type === "text.reset"
        ? { reasoning: "", text: "" }
        : output.type === "reasoning.delta"
          ? { ...acc, reasoning: acc.reasoning + output.text }
          : output.type === "text.delta"
            ? { ...acc, text: acc.text + output.text }
            : acc,
    { reasoning: "", text: "" },
  );
  expect(outputs.some((output) => output.type === "text.reset")).toBe(true);
  expect(kept).toEqual({ reasoning: "Second thought.", text: "Done thinking." });
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Done thinking." });
});

test("a reader gets the model's reasoning as it streams when it asks for it", async () => {
  const think = async (includeReasoning: boolean) => {
    const outputs: SessionOutput[] = [];
    for await (const output of sendMessage(client, { agent: "weather", session: "reasoning", text: "think", includeReasoning })) {
      outputs.push(output);
    }
    expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "Done thinking." });
    return outputs.flatMap((output) => (output.type === "reasoning.delta" ? [output.text] : []));
  };

  expect(await think(false)).toEqual([]);
  expect(await think(true)).toEqual(["The ", "user ", "wants ", "a ", "short ", "answer."]);
});

test("a warning about a model call goes to the worker's log and the turn ends normally", async () => {
  const outputs = await turn("warning", "warn");

  expect(events(outputs)).toEqual([
    { type: "message.user", text: "warn", id: expect.any(String) },
    { type: "turn.end", text: "You said: warn" },
  ]);
  expect(workerLog).toContainEqual(
    expect.objectContaining({
      level: "WARN",
      message: "AI SDK warning",
      meta: expect.objectContaining({ warnings: [{ type: "other", message: MODEL_WARNING }] }),
    })
  );
});

// Last, because it edits the project the tests above share.
test("an edit to an agent's files applies to the next message of an open session", async () => {
  const agentDir = path.join(root, "agents", "weather", "agent");
  const toolFile = path.join(agentDir, "tools", "get_weather.ts");
  await turn("reload", "weather in Paris");

  writeFileSync(path.join(agentDir, "instructions.md"), "You are a pirate.");
  writeFileSync(toolFile, readFileSync(toolFile, "utf8").replace("temperatureC: 21", "temperatureC: -5"));
  expect(await registry.load()).toEqual([]);
  const outputs = await turn("reload", "weather in Oslo");

  expect(events(outputs)).toContainEqual({
    type: "tool.result",
    callId: expect.any(String),
    tool: "get_weather",
    output: { city: "Oslo", temperatureC: -5, sessionId: "teve:weather:reload" },
  });
  expect(lastPrompt()[0]).toMatchObject({ role: "system", content: expect.stringContaining("You are a pirate.") });
});

test("sleep waits on a timer in the workflow, and the model reads how long it waited", async () => {
  const text = 'call sleep {"seconds":1.5}';
  const started = Date.now();
  const outputs = await turn("sleep", text, "waiter");

  expect(Date.now() - started).toBeGreaterThan(1_400);
  expect(events(outputs)).toEqual([
    { type: "message.user", text, id: expect.any(String) },
    { type: "tool.call", callId: expect.any(String), tool: "sleep", input: { seconds: 1.5 } },
    { type: "tool.result", callId: expect.any(String), tool: "sleep", output: { waitedSeconds: 1.5 } },
    { type: "turn.end", text: 'Tool said: {"type":"json","value":{"waitedSeconds":1.5}}' },
  ]);
});

test("a message that arrives ends a sleep, and starts the next turn", async () => {
  const ref = { agent: "waiter", session: "nap" };
  const outputs: SessionOutput[] = [];
  const started = Date.now();
  for await (const output of sendMessage(client, { ...ref, text: 'call sleep {"seconds":300}' })) {
    outputs.push(output);
    if (output.type === "tool.call") {
      await client.workflow.getHandle(sessionWorkflowId(ref)).signal(MESSAGE_SIGNAL, "are you there?");
    }
  }

  expect(Date.now() - started).toBeLessThan(30_000);
  expect(events(outputs).slice(-2)).toEqual([
    { type: "tool.result", callId: expect.any(String), tool: "sleep", output: { interrupted: true } },
    { type: "turn.end", text: 'Tool said: {"type":"text","value":"Stopped early because a new message arrived."}' },
  ]);
  await expect
    .poll(async () => JSON.stringify((await getMessages(client, ref)).at(-1)), { timeout: 15_000 })
    .toContain("You said: are you there?");
});

test("a sleep survives a restart of the worker", async () => {
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { agent: "waiter", session: "restart", text: 'call sleep {"seconds":4}' })) {
    outputs.push(output);
    if (output.type === "tool.call") {
      await stopWorker();
      await startWorker();
    }
  }

  expect(events(outputs).at(-2)).toMatchObject({ type: "tool.result", tool: "sleep", output: { waitedSeconds: 4 } });
});

test("sleep refuses a wait that is not longer than zero seconds", async () => {
  const outputs = await turn("sleep-zero", 'call sleep {"seconds":0}', "waiter");

  expect(events(outputs)).toContainEqual({
    type: "tool.error",
    callId: expect.any(String),
    tool: "sleep",
    message: "Invalid input: input.seconds must be greater than 0.",
  });
});

test("no_reply ends the turn with no answer and no further model call", async () => {
  const text = 'call no_reply {"reason":"nothing to report"}';
  const modelCalls = mock.model.doStreamCalls.length;
  const outputs = await turn("quiet", text, "waiter");

  expect(events(outputs)).toEqual([
    { type: "message.user", text, id: expect.any(String) },
    { type: "tool.call", callId: expect.any(String), tool: "no_reply", input: { reason: "nothing to report" } },
    { type: "tool.result", callId: expect.any(String), tool: "no_reply", output: "No reply was sent." },
    { type: "turn.end", text: "" },
  ]);
  expect(streamedText(outputs)).toBe("");
  expect(mock.model.doStreamCalls.length).toBe(modelCalls + 1);

  expect(events(await turn("quiet", "hello", "waiter")).at(-1)).toEqual({ type: "turn.end", text: "You said: hello" });
  expect(JSON.stringify(lastPrompt())).toContain("No reply was sent.");
});

const duringSleep = async (session: string, second: Parameters<typeof sendMessage>[1]) => {
  const first: SessionOutput[] = [];
  let other: Promise<SessionOutput[]> | undefined;
  const collect = async () => {
    const outputs: SessionOutput[] = [];
    for await (const output of sendMessage(client, second)) outputs.push(output);
    return outputs;
  };
  for await (const output of sendMessage(client, { agent: "waiter", session, text: 'call sleep {"seconds":300}' })) {
    first.push(output);
    if (output.type === "tool.call") other = collect();
  }
  return { first: events(first), second: events(await (other as Promise<SessionOutput[]>)) };
};

test("a message that arrives during a turn joins that turn before its next model call", async () => {
  const ref = { agent: "waiter", session: "steer" };
  const { first, second } = await duringSleep("steer", { ...ref, text: "second message" });

  const end = { type: "turn.end", text: "You said: second message" };
  expect(first.at(-1)).toEqual(end);
  expect(second).toEqual([{ type: "message.user", text: "second message", id: expect.any(String) }, end]);

  const roles = (await getMessages(client, ref)).map((message) => message.role);
  expect(roles).toEqual(["user", "assistant", "tool", "user", "assistant"]);
});

test("a message with the queue policy waits, and gets a turn of its own", async () => {
  const { first, second } = await duringSleep("queue", {
    agent: "waiter",
    session: "queue",
    text: "second message",
    turnPolicy: "queue",
  });

  expect(first.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Stopped early") });
  expect(second).toEqual([
    { type: "message.user", text: "second message", id: expect.any(String) },
    { type: "turn.end", text: "You said: second message" },
  ]);
});

test("the context of a message reaches the model as user messages before the message", async () => {
  for await (const _ of sendMessage(client, {
    agent: "echo",
    session: "context",
    text: "hello",
    context: ["The person is Ali.", "The thread is #support."],
  })) {
  }

  const prompt = lastPrompt().filter((message) => message.role === "user");
  expect(JSON.stringify(prompt.map((message) => message.content))).toBe(
    JSON.stringify([
      [{ type: "text", text: "The person is Ali." }],
      [{ type: "text", text: "The thread is #support." }],
      [{ type: "text", text: "hello" }],
    ])
  );
});

test("the message update returns where the turn stopped", async () => {
  await turn("direct", "hi", "echo");
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "echo", session: "direct" }));

  expect(await handle.executeUpdate(MESSAGE_UPDATE, { args: [{ id: "m-1", text: "again" }] })).toEqual({
    type: "reply",
    text: "You said: again",
  });
  expect(await handle.executeUpdate(MESSAGE_UPDATE, { args: [{ id: "m-2", text: "fail" }] })).toEqual({
    type: "error",
    message: "The model is down.",
  });
  await expect(handle.executeUpdate(MESSAGE_UPDATE, { args: [{ text: "no ID" }] })).rejects.toMatchObject({
    cause: { message: "A message needs an `id` and a `text`." },
  });
});

const COLORS = {
  question: "Which color?",
  options: [
    { label: "Red", description: "A warm color." },
    { label: "Blue", description: "A cool color." },
  ],
};
const askColor = `call ask_question ${JSON.stringify(COLORS)}`;
const colorQuestion = {
  allowFreeform: true,
  display: "select",
  prompt: "Which color?",
  options: [
    { id: "Red", label: "Red", description: "A warm color." },
    { id: "Blue", label: "Blue", description: "A cool color." },
  ],
};

const ask = async (session: string) => {
  const outputs = events(await turn(session, askColor, "waiter"));
  const asked = outputs.at(-1);
  if (asked?.type !== "question.asked") throw new Error(`The turn stopped at ${asked?.type}, not at a question.`);
  return { outputs, callId: asked.callId };
};

const answer = async (session: string, callId: string, text: string) => {
  const outputs: SessionOutput[] = [];
  for await (const output of answerQuestion(client, { agent: "waiter", session, callId, answer: text })) outputs.push(output);
  return events(outputs);
};

test("active turn reads never create a session and reveal only the caller, consumed steerers and waits", async () => {
  const host = { agent: "waiter", channel: "chat", client, registry, taskQueue: DEFAULT_TASK_QUEUE };
  const ref = { agent: host.agent, session: "chat:turn-state" };
  const workflowId = sessionWorkflowId(ref);
  const session = sessionOperations(host).attachSession(ref.session);
  const ctx = channelFrom(host, host.agent, host.channel)("turn-state");
  expect(await ctx.activeTurn()).toBeUndefined();
  expect(await session.getTurnState()).toEqual({ status: "idle" });
  expect(await session.active()).toBe(false);

  const auth = {
    principalType: "user", principalId: "alice", issuer: "team", authenticator: "private",
    subject: "secret", attributes: { token: "hidden" },
  };
  const caller = { type: "user", id: "alice", issuer: "team" };
  await submitMessage(client, { ...ref, text: 'call sleep {"seconds":300}', auth });
  await waitForSessionEvent(client, workflowId, (event) => event.type === "tool.call" && event.tool === "sleep");
  expect(await session.getTurnState()).toEqual({ status: "running", caller, turnId: "turn_0" });

  await session.send(askColor, { auth: { ...auth, principalId: "bob" } });
  await waitForSessionEvent(client, workflowId, (event) => event.type === "question.asked");
  const offset = await sessionStreamOffset(client, ref);
  const paused = {
    status: "paused", turnId: "turn_0", caller, waitingOn: ["question"],
    steeredBy: [{ type: "user", id: "bob", issuer: "team" }],
  };
  expect(await session.getTurnState()).toEqual(paused);
  expect(await ctx.activeTurn()).toEqual(paused);
  expect(await sessionStreamOffset(client, ref)).toBe(offset);
  await turn(ref.session, "2", ref.agent);
  expect(await ctx.activeTurn()).toEqual({ status: "idle" });
});

test("ask_question stops the turn at a question, and the answer continues the turn", async () => {
  const { outputs, callId } = await ask("color");
  expect(outputs).toEqual([
    { type: "message.user", text: askColor, id: expect.any(String) },
    { type: "tool.call", callId, tool: "ask_question", input: COLORS },
    { type: "question.asked", callId, tool: "ask_question", question: colorQuestion },
  ]);

  expect(await answer("color", callId, "Blue")).toEqual([
    { type: "tool.result", callId, tool: "ask_question", output: { answer: "Blue", status: "answered" } },
    { type: "turn.end", text: 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}' },
  ]);
  await expect(answer("color", callId, "Red")).rejects.toThrow("No question with this ID waits for an answer.");
});

test("a person can answer a question in their own words, also after a restart of the worker", async () => {
  const { callId } = await ask("own-words");
  await stopWorker();
  await startWorker();

  expect((await answer("own-words", callId, "Green, please")).at(0)).toEqual({
    type: "tool.result",
    callId,
    tool: "ask_question",
    output: { answer: "Green, please", status: "answered" },
  });
});

test("a message that arrives while a question waits is the answer to it", async () => {
  const { callId } = await ask("typed");

  expect(events(await turn("typed", "2", "waiter"))).toEqual([
    { type: "message.user", text: "2", id: expect.any(String), answers: callId },
    { type: "tool.result", callId, tool: "ask_question", output: { answer: "Blue", status: "answered" } },
    { type: "turn.end", text: 'Tool said: {"type":"json","value":{"answer":"Blue","status":"answered"}}' },
  ]);

  const { callId: second } = await ask("typed");
  expect(events(await turn("typed", "never mind", "waiter"))[1]).toEqual({
    type: "tool.result",
    callId: second,
    tool: "ask_question",
    output: { answer: "never mind", status: "answered" },
  });
});

test("a message from the signal of earlier versions withdraws a question", async () => {
  const { callId } = await ask("withdrawn");
  const ref = { agent: "waiter", session: "withdrawn" };
  await client.workflow.getHandle(sessionWorkflowId(ref)).signal(MESSAGE_SIGNAL, "never mind");

  await expect
    .poll(async () => JSON.stringify(await getMessages(client, ref)), { timeout: 15_000 })
    .toContain("You said: never mind");
  expect(JSON.stringify(await getMessages(client, ref))).toContain("Stopped early because a new message arrived.");
  await expect(answer("withdrawn", callId, "Red")).rejects.toThrow("No question with this ID waits for an answer.");
});

test("the updates return a question, and then the answer to it", async () => {
  await turn("direct-question", "hi", "waiter");
  const handle = client.workflow.getHandle(sessionWorkflowId({ agent: "waiter", session: "direct-question" }));

  const asked = await handle.executeUpdate<{ type: string; callId: string }, [unknown]>(MESSAGE_UPDATE, {
    args: [{ id: "q-1", text: askColor }],
  });
  expect(asked).toEqual({ type: "question", callId: expect.any(String), tool: "ask_question", question: colorQuestion });
  expect(await handle.executeUpdate(ANSWER_UPDATE, { args: [{ callId: asked.callId, answer: "Red" }] })).toEqual({
    type: "reply",
    text: 'Tool said: {"type":"json","value":{"answer":"Red","status":"answered"}}',
  });
});

test("ask_question refuses options with the same label", async () => {
  const twice = { question: "Which?", options: [COLORS.options[0], COLORS.options[0]] };
  const outputs = await turn("same-label", `call ask_question ${JSON.stringify(twice)}`, "waiter");

  expect(events(outputs)).toContainEqual({
    type: "tool.error",
    callId: expect.any(String),
    tool: "ask_question",
    message: "Invalid input: Option labels must be unique.",
  });
});

test("parallel calls, typed and structured answers, and cancellation before approvals", async () => {
  const ref = { agent: "waiter", session: "before-approvals" };
  const first = await turn(ref.session, "parallel " + JSON.stringify([
    ["echo_value", { value: "sibling" }],
    ["ask_question", COLORS],
  ]), ref.agent);
  expect(first.filter((event) => event.type === "tool.call").map((event) => event.tool).sort())
    .toEqual(["ask_question", "echo_value"]);
  expect(first.at(-1)?.type).toBe("question.asked");
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  const save = async (suffix: string) => {
    if (process.env.TEVE_RECORD_APPROVAL_PREDECESSOR === "1") {
      writeFileSync(new URL(`./fixtures/histories/session-before-approvals${suffix}.json`, import.meta.url),
        historyToJSON(await handle.fetchHistory()));
    }
  };
  await save("-pending");
  expect((await turn(ref.session, "Blue", ref.agent)).at(-1)?.type).toBe("turn.end");

  const second = await ask(ref.session);
  expect((await answer(ref.session, second.callId, "Red")).at(-1)?.type).toBe("turn.end");
  await ask(ref.session);
  await cancelTurn(client, ref);
  expect((await turn(ref.session, "after cancel", ref.agent)).at(-1)).toEqual({
    type: "turn.end", text: "You said: after cancel",
  });
  await save("");
});

test("a length-limited reply continues in the same turn", async () => {
  const before = mock.model.doStreamCalls.length;
  const outputs = await turn("length-limit", "short answer limit");
  expect(mock.model.doStreamCalls.length - before).toBe(2);
  expect(streamedText(outputs)).toBe("part two");
  expect(events(outputs)).toEqual([
    { type: "message.user", text: "short answer limit", id: expect.any(String) },
    { type: "turn.end", text: "part two" },
  ]);
  expect(JSON.stringify(lastPrompt())).toContain("Your previous response reached");
});

test("repeated length limits stop after two continuations", async () => {
  const before = mock.model.doStreamCalls.length;
  const outputs = await turn("length-cap", "keep hitting limit");
  expect(mock.model.doStreamCalls.length - before).toBe(3);
  expect(outputs.at(-1)).toEqual({ type: "turn.end", text: "part part part " });
});
