import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getMessages, sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { ContextContainer, ContinuationTokenKey, contextStorage } from "../src/sandbox/shims/context.js";
import { dispatchOccurrence, occurrenceHost, PermanentScheduleError, setScheduleCaller } from "../src/schedules/runtime.js";
import type { ScheduleOccurrenceInput } from "../src/types.js";
import { schedules } from "../src/vendor/eve/schedules/client.js";
import type {
  DefinedDynamicSchedules,
  ScheduleOccurrenceEvent,
  ScheduleRecord,
} from "../src/vendor/eve/schedules/subscription.js";
import {
  AgentRegistry,
  type ChannelHandler,
  createChannelHandler,
  createDevScheduleRoutes,
  createTeveWorker,
  syncSchedules,
} from "../src/worker.js";
import type { Inbound, PlatformCall } from "./fixtures/project/lib/chat-adapter.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let handler: ChannelHandler;

type Globals = typeof globalThis & Record<symbol, unknown>;
const shared = <T>(name: string, initial: T): T => (((globalThis as Globals)[Symbol.for(name)] as T | undefined) ??= initial);
const calls = shared<PlatformCall[]>("teve.test.platform-calls", []);
const events = shared<ScheduleOccurrenceEvent[]>("teve.test.schedule-events", []);
const denied = shared<Set<string>>("teve.test.schedule-denied", new Set());
const results = shared<Record<string, unknown>[]>("teve.test.schedule-results", []);

const shown = (thread: string) => {
  const messages = new Map<string, unknown>();
  for (const call of calls.filter((candidate) => candidate.threadId === thread)) {
    if (call.method === "postMessage" || call.method === "editMessage") messages.set(call.messageId as string, call.body);
  }
  return [...messages.values()].map((body) => (body as { markdown?: string }).markdown ?? body) as string[];
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  root = copyFixture();
  cpSync(path.join(import.meta.dirname, "fixtures/schedules/agents/planner"), path.join(root, "agents/planner"), { recursive: true });
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  handler = createChannelHandler({ registry, client });
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  rmSync(root, { recursive: true, force: true });
});

let sent = 0;

async function say(
  thread: string, text: string, user = "alice", reply = /^(Tool said: .*\}|You said: .*)$/s,
): Promise<string> {
  const before = shown(thread).length;
  const body: Inbound = { kind: "message", thread, id: `m-${++sent}`, text, user };
  const response = await handler(new Request("http://localhost/eve/v1/plan", { method: "POST", body: JSON.stringify(body) }));
  expect(response?.status).toBe(200);
  await handler.settled();
  await expect.poll(() => shown(thread).length, { timeout: 20_000 }).toBeGreaterThan(before);
  await expect.poll(() => shown(thread).at(-1), { timeout: 20_000 }).toMatch(reply);
  return shown(thread).at(-1) as string;
}

async function call<T = unknown>(thread: string, tool: string, input: unknown, user = "alice"): Promise<T> {
  const before = shown(thread).length;
  await say(thread, `call ${tool} ${JSON.stringify(input)}`, user);
  const isToolAnswer = (message: string) => /^Tool said: .*\}$/s.test(message);
  await expect.poll(() => shown(thread).slice(before).some(isToolAnswer), { timeout: 20_000 }).toBe(true);
  const answer = shown(thread).slice(before).find(isToolAnswer) as string;
  const result = JSON.parse(answer.slice("Tool said: ".length)) as { type: string; value: T };
  return result.value;
}

const temporalSchedules = async () => {
  const ids: string[] = [];
  for await (const schedule of client.schedule.list()) ids.push(schedule.scheduleId);
  return ids;
};

test("a dynamic schedules definition gives the agent one tool for each operation", () => {
  const { manifest, schedules } = registry.get("planner");
  expect([...schedules.keys()]).toEqual(["digests", "reminders", "team/notes/personal", "team/notes/shared"]);
  const tools = manifest.tools.filter((tool) => tool.name.startsWith("schedule__reminders__"));
  expect(tools.map((tool) => tool.name)).toEqual(
    ["create", "delete", "disable", "enable", "get", "invoke", "list", "update"].map((operation) => `schedule__reminders__${operation}`)
  );
  const create = tools[0] as (typeof tools)[number];
  expect(create.description).toMatch(/^Reminders that the agent posts.*\n\nCreate future work, not an immediate action\./s);
  expect(create.inputSchema).toMatchObject({
    required: ["name", "expression", "payload"],
    properties: { payload: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } },
  });
  const scoped = manifest.tools.find((tool) => tool.name === "schedule__team-notes__list");
  expect(scoped?.inputSchema).toMatchObject({ properties: { scope: { enum: ["personal", "shared"] } } });
});

let water: ScheduleRecord;

test("the model creates a schedule, and it is a Temporal Schedule that belongs to its creator", async () => {
  water = await call<ScheduleRecord>("plan:t-1", "schedule__reminders__create", {
    name: "water",
    expression: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Paris" },
    payload: { task: "Water the plants." },
  });
  expect(water).toMatchObject({
    displayName: "water",
    expression: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Paris" },
    state: "active",
  });
  expect(water.name).toMatch(/^water--[0-9a-f-]{36}$/);
  expect(water.scheduleId).toMatch(/^teve-schedule:eve-[\w-]+:water--/);

  const description = await client.schedule.getHandle(water.scheduleId).describe();
  expect(description.spec.timezone).toBe("Europe/Paris");
  expect(description.action).toMatchObject({ type: "startWorkflow", workflowType: "scheduleOccurrence", taskQueue: "teve" });
  const [stored] = description.action.args as [ScheduleOccurrenceInput];
  expect(stored).toMatchObject({
    agent: "planner",
    collection: "reminders",
    name: water.name,
    payload: {
      eve: { application: "planner", collection: "reminders", version: 3 },
      envelope: {
        payload: { task: "Water the plants.", threadId: "plan:t-1" },
        principal: { type: "user", authenticator: "test", principalId: "alice" },
      },
    },
  });
});

test("each person lists, reads, and changes only their own schedules", async () => {
  const mine = await call<{ data: ScheduleRecord[]; cursor: string | null }>("plan:t-1", "schedule__reminders__list", {});
  expect(mine.data.map((record) => record.name)).toEqual([water.name]);
  expect(mine.cursor).toBeNull();

  const theirs = await call<{ data: ScheduleRecord[] }>("plan:t-bob", "schedule__reminders__list", {}, "bob");
  expect(theirs.data).toEqual([]);
  expect(await call("plan:t-bob", "schedule__reminders__get", { name: water.name }, "bob")).toBeNull();
  expect(await call("plan:t-bob", "schedule__reminders__disable", { name: water.name }, "bob")).toMatch(/was not found/);
  expect(await call<ScheduleRecord>("plan:t-1", "schedule__reminders__get", { name: water.name })).toMatchObject({ state: "active" });
});

test("an invoke runs the schedule now: `run` starts a session of its own, and the agent answers in the thread", async () => {
  expect(await call("plan:t-1", "schedule__reminders__invoke", { name: water.name })).toEqual({ accepted: true });

  await expect.poll(() => shown("plan:t-1").at(-1), { timeout: 30_000 }).toBe("You said: Water the plants.");
  await expect.poll(() => events.length, { timeout: 20_000 }).toBe(1);
  const [event] = events as [ScheduleOccurrenceEvent];
  expect(event).toMatchObject({
    type: "occurrence.dispatched",
    collection: "reminders",
    name: water.name,
    scheduleId: water.scheduleId,
    occurrence: { displayName: "water", collection: "reminders" },
    schedule: { principal: { principalId: "alice" } },
  });
  expect(event.occurrence.executionId).toMatch(/^teve-occurrence:/);
  expect(event.sessionIds).toHaveLength(1);
  expect(event.sessionIds?.[0]).toMatch(/^teve:planner:chat:eve-scheduled-send:[0-9a-f]{64}$/);
  expect(Date.parse(event.occurrence.scheduledAt)).toBeGreaterThan(Date.now() - 60_000);
  const occurrence = await client.workflow.getHandle(event.occurrence.executionId).describe();
  expect(occurrence.status.name).toBe("COMPLETED");
});

test("a scheduled session has no person: a question gets no answer and the turn goes on", async () => {
  const question = { question: "Which color?", options: [{ label: "Red", description: "Warm." }, { label: "Blue", description: "Cool." }] };
  const asking = await call<ScheduleRecord>("plan:t-2", "schedule__reminders__create", {
    name: "ask",
    expression: { type: "single", at: "2099-01-01T09:00", timezone: "UTC" },
    payload: { task: `call ask_question ${JSON.stringify(question)}` },
  });
  expect(asking).toMatchObject({ state: "active", expression: { type: "single", at: "2099-01-01T09:00" } });
  await call("plan:t-2", "schedule__reminders__invoke", { name: asking.name });

  await expect
    .poll(() => shown("plan:t-2").at(-1), { timeout: 30_000 })
    .toBe('Tool said: {"type":"json","value":{"status":"unavailable"}}');
  expect(await call<ScheduleRecord>("plan:t-2", "schedule__reminders__get", { name: asking.name })).toMatchObject({ state: "active" });
  expect(await call("plan:t-2", "schedule__reminders__delete", { name: asking.name })).toEqual({ deleted: true });
});

test("a scheduled session reads schedules and cannot change them, and `run` and a tool of the agent's own use the client", async () => {
  const snooze = await call<ScheduleRecord>("plan:t-4", "snooze", { task: "Count my reminders." });
  expect(snooze).toMatchObject({ displayName: "snooze", state: "active", expression: { type: "single" } });
  await call("plan:t-4", "schedule__reminders__invoke", { name: snooze.name });
  await expect.poll(() => shown("plan:t-4").at(-1), { timeout: 30_000 }).toBe("You said: You have 2 reminders.");

  const input = { name: "more", expression: { type: "delay", minutes: 5 }, payload: { task: "Again." } };
  const spawner = await call<ScheduleRecord>("plan:t-4", "schedule__reminders__create", {
    name: "spawn",
    expression: { type: "delay", minutes: 60 },
    payload: { task: `call schedule__reminders__create ${JSON.stringify(input)}` },
  });
  const before = await temporalSchedules();
  await call("plan:t-4", "schedule__reminders__invoke", { name: spawner.name });
  await expect.poll(() => shown("plan:t-4").at(-1), { timeout: 30_000 }).toMatch(/Tool said: .*this session cannot change schedules/);
  expect(await temporalSchedules()).toEqual(before);

  for (const name of [snooze.name, spawner.name]) await call("plan:t-4", "schedule__reminders__delete", { name });
});

test('with `session: "thread"`, a firing joins the conversation of the thread, and a person can answer it', async () => {
  expect(await say("plan:t-5", "The list has two items.")).toBe("You said: The list has two items.");
  const question = { question: "Which item?", options: [{ label: "First", description: "One." }, { label: "Second", description: "Two." }] };
  const asking = await call<ScheduleRecord>("plan:t-5", "schedule__reminders__create", {
    name: "morning",
    expression: { type: "cron", cron: "0 9 * * *" },
    payload: { task: `call ask_question ${JSON.stringify(question)}`, inThread: true },
  });
  events.length = 0;
  await client.schedule.getHandle(asking.scheduleId).trigger();

  const cardOf = () =>
    calls.findLast((candidate) => candidate.threadId === "plan:t-5" && (candidate.body as { card?: unknown } | undefined)?.card !== undefined);
  await expect.poll(cardOf, { timeout: 30_000 }).toBeDefined();
  const card = cardOf() as PlatformCall;
  const second = (JSON.stringify(card.body).match(/eve_input:[^"]+/g) ?? []).find((id) => id.endsWith(":Second")) as string;
  const click: Inbound = { kind: "action", thread: "plan:t-5", messageId: card.messageId as string, actionId: second, value: "Second" };
  await handler(new Request("http://localhost/eve/v1/plan", { method: "POST", body: JSON.stringify(click) }));
  await handler.settled();
  await expect
    .poll(() => shown("plan:t-5").at(-1), { timeout: 30_000 })
    .toBe('Tool said: {"type":"json","value":{"answer":"Second","status":"answered"}}');

  const [event] = events as [ScheduleOccurrenceEvent];
  expect(event).toMatchObject({ type: "occurrence.dispatched", sessionIds: ["teve:planner:chat:plan:t-5"] });
  const thread = { agent: "planner", session: "chat:plan:t-5" };
  const conversation = await getMessages(client, thread);
  expect(JSON.stringify(conversation)).toContain("The list has two items.");
  expect(JSON.stringify(conversation)).toContain("Which item?");
  expect(await say("plan:t-5", "Why is the second one open?")).toBe("You said: Why is the second one open?");
  expect(await getMessages(client, thread)).toHaveLength(conversation.length + 2);

  const queued = await call<ScheduleRecord>("plan:t-5", "schedule__reminders__create", {
    name: "queued",
    expression: { type: "cron", cron: "0 11 * * *" },
    payload: { task: "Queued.", inThread: true },
  });
  const busyWorkflowId = sessionWorkflowId(thread);
  const busyOffset = await WorkflowStreamClient.create(client, busyWorkflowId).getOffset();
  const busy: Inbound = { kind: "message", thread: "plan:t-5", id: "m-busy", text: 'call sleep {"seconds":30}', user: "alice" };
  await handler(new Request("http://localhost/eve/v1/plan", { method: "POST", body: JSON.stringify(busy) }));
  await handler.settled();
  await waitForSessionEvent(client, busyWorkflowId, (event) => event.type === "tool.call" && event.tool === "sleep", busyOffset);
  await client.schedule.getHandle(queued.scheduleId).trigger();
  await expect.poll(() => shown("plan:t-5").at(-1), { timeout: 30_000 }).toBe("You said: Queued.");
  expect(shown("plan:t-5").at(-2)).toBe('Tool said: {"type":"text","value":"Stopped early because a new message arrived."}');

  const maker = await call<ScheduleRecord>("plan:t-5", "schedule__reminders__create", {
    name: "maker",
    expression: { type: "cron", cron: "0 10 * * *" },
    payload: {
      task: `call schedule__reminders__create ${JSON.stringify({ name: "made", expression: { type: "delay", minutes: 90 }, payload: { task: "Later." } })}`,
      inThread: true,
    },
  });
  await client.schedule.getHandle(maker.scheduleId).trigger();
  await expect.poll(() => shown("plan:t-5").at(-1), { timeout: 30_000 }).toMatch(/Tool said: .*"displayName":"made"/);

  const mine = await call<{ data: ScheduleRecord[] }>("plan:t-5", "schedule__reminders__list", {});
  for (const record of mine.data.filter((candidate) => ["morning", "maker", "made", "queued"].includes(candidate.displayName ?? ""))) {
    await call("plan:t-5", "schedule__reminders__delete", { name: record.name });
  }
});

test("a send carries earlier conversation, a title, and a schema, and its result has the structured answer", async () => {
  const counter = await call<ScheduleRecord>("plan:t-6", "schedule__reminders__create", {
    name: "count",
    expression: { type: "cron", cron: "0 9 * * 1" },
    payload: { task: 'call eve__reply {"count":2}', structured: true },
  });
  const posts = shown("plan:t-6").length;
  await client.schedule.getHandle(counter.scheduleId).trigger();

  await expect.poll(() => results.length, { timeout: 30_000 }).toBe(1);
  const [result] = results as [Record<string, unknown>];
  expect(result).toMatchObject({ status: "completed", data: { count: 2 }, reply: "" });
  expect(shown("plan:t-6")).toHaveLength(posts);
  const sessionId = result.sessionId as string;
  const conversation = await getMessages(client, { agent: "planner", session: sessionId.slice("teve:planner:".length) });
  expect(conversation.slice(0, 3)).toEqual([
    { role: "user", content: "We count the reminders every Monday." },
    { role: "assistant", content: "Understood." },
    { role: "user", content: 'call eve__reply {"count":2}' },
  ]);
  expect(await (await client.workflow.getHandle(sessionId).describe()).staticSummary()).toBe("Count for the weekly report");

  await call("plan:t-6", "schedule__reminders__update", {
    name: counter.name,
    payload: { task: 'call eve__reply {"count":"two"}', structured: true },
  });
  await client.schedule.getHandle(counter.scheduleId).trigger();
  await expect.poll(() => results.length, { timeout: 30_000 }).toBe(2);
  expect(results[1]).toMatchObject({
    status: "failed",
    error: {
      code: "OUTPUT_SCHEMA_NOT_FULFILLED",
      message: "The agent could not produce a result matching the requested schema.",
    },
  });
  await call("plan:t-6", "schedule__reminders__delete", { name: counter.name });
});

test('with `tool: "deferred"`, the model finds the schedule tools with a search and calls one through `teve__tool`', async () => {
  const { manifest, deferred } = registry.get("planner");
  expect(manifest.tools.filter((tool) => tool.name.startsWith("schedule__digests"))).toEqual([]);
  expect(manifest.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["teve__search", "teve__tool"]));
  expect(manifest.instructions).toContain("- schedule__digests__: Digests of the week's work.");
  expect([...deferred.keys()]).toHaveLength(8);

  const found = await call<{ results: { tool: string; signature: string }[]; searched: number }>("plan:t-7", "teve__search", {
    query: "schedule__digests__",
  });
  expect(found.searched).toBe(8);
  expect(found.results.map((result) => result.tool)).toContain("schedule__digests__create");

  const created = await call<ScheduleRecord>("plan:t-7", "teve__tool", {
    name: "schedule__digests__create",
    input: { name: "weekly", expression: { type: "cron", cron: "0 9 * * 5" }, payload: { topic: "Releases" } },
  });
  expect(created).toMatchObject({ displayName: "weekly", state: "active" });
  const listed = await call<{ data: ScheduleRecord[] }>("plan:t-7", "teve__tool", { name: "schedule__digests__list" });
  expect(listed.data.map((record) => record.name)).toEqual([created.name]);
  expect(await call("plan:t-7", "teve__tool", { name: "schedule__digests__get", input: {} })).toMatch(/Invalid input/);
  expect(await call("plan:t-7", "teve__tool", { name: "schedule__digests__nope" })).toMatch(/No tool named/);
});

test("a directly called deferred schedule uses the catalog, validates input, and respects caller scope", async () => {
  const thread = "plan:repair-deferred-schedule";
  const created = await call<ScheduleRecord>(thread, "schedule__digests__create", {
    name: "repair", expression: { type: "cron", cron: "0 9 * * 5" }, payload: { topic: "Releases" },
  });
  expect(created).toMatchObject({ displayName: "repair", state: "active" });
  expect(await call(thread, "schedule__digests__get", { name: created.name }, "bob")).toBeNull();
  expect(await call(thread, "schedule__digests__get", {})).toMatch(/Invalid input/);
  expect(await call(thread, "schedule__digests__nope", {})).toMatch(/schedule__digests__nope.*teve__search/);
  expect(await call(thread, "schedule__digests__delete", { name: created.name })).toEqual({ deleted: true });

  const history = await getMessages(client, { agent: "planner", session: "chat:" + thread });
  expect(JSON.stringify(history)).toContain('"toolName":"teve__tool","input":{"name":"schedule__digests__create"');
});

test("a deferred schedule repair obeys step filtering and tool choice", async () => {
  const file = path.join(root, "agents/planner/agent.ts");
  const original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, `import { defineAgent } from "@nautilusengineering/teve";
      export default defineAgent({
        model: "mock",
        prepareStep(ctx) {
          if (ctx.session.name.endsWith("filtered")) return { activeTools: ["teve__search"] };
          if (ctx.session.name.endsWith("text-only")) return { toolChoice: "none" };
          return { toolChoice: { type: "tool", toolName: "teve__search" } };
        },
      });`);
    expect(await registry.load()).toEqual([]);
    for (const [mode, error] of [
      ["filtered", /AI_NoSuchToolError.*schedule__digests__list/],
      ["text-only", /tool choice was none/],
      ["forced", /did not contain a call to the required tool 'teve__search'/],
    ] as const) {
      await say(`plan:repair-${mode}`, "call schedule__digests__list {}", "alice", error);
    }
  } finally {
    writeFileSync(file, original);
    expect(await registry.load()).toEqual([]);
  }
});

test("a schedule can be disabled, enabled, updated, and deleted", async () => {
  expect(await call<ScheduleRecord>("plan:t-1", "schedule__reminders__disable", { name: water.name })).toMatchObject({ state: "inactive" });
  expect((await client.schedule.getHandle(water.scheduleId).describe()).state.paused).toBe(true);

  const moved = await call<ScheduleRecord>("plan:t-1", "schedule__reminders__update", {
    name: water.name,
    expression: { type: "cron", cron: "30 7 * * *" },
  });
  expect(moved).toMatchObject({ name: water.name, state: "inactive", expression: { type: "cron", cron: "30 7 * * *" } });
  const [stored] = (await client.schedule.getHandle(water.scheduleId).describe()).action.args as [ScheduleOccurrenceInput];
  expect(stored.payload).toMatchObject({ envelope: { payload: { task: "Water the plants." }, principal: { principalId: "alice" } } });

  expect(await call<ScheduleRecord>("plan:t-1", "schedule__reminders__enable", { name: water.name })).toMatchObject({ state: "active" });
  expect(await call("plan:t-1", "schedule__reminders__delete", { name: water.name })).toEqual({ deleted: true });
  expect(await call("plan:t-1", "schedule__reminders__get", { name: water.name })).toBeNull();
  expect(await temporalSchedules()).not.toContain(water.scheduleId);
});

test("a write that the definition refuses writes no schedule, and the model reads why", async () => {
  const before = await temporalSchedules();
  expect(
    await call("plan:t-1", "schedule__reminders__create", { name: "bad", expression: { type: "delay", minutes: 5 }, payload: { task: "" } })
  ).toMatch(/Invalid input/);
  expect(
    await call("plan:t-1", "schedule__reminders__create", { name: "bad", expression: { type: "cron", cron: "0 9 * * 9" }, payload: { task: "x" } })
  ).toMatch(/DayOfWeek/);
  expect(
    await call("plan:t-1", "schedule__reminders__create", { name: "bad", expression: { type: "single", at: "2099-02-30T09:00" }, payload: { task: "x" } })
  ).toMatch(/is not a date and a time that exist/);
  expect(await temporalSchedules()).toEqual(before);
});

test("when `auth` denies the creator, the occurrence fails with no retry and `occurrence.failed` says why", async () => {
  const carol = await call<ScheduleRecord>(
    "plan:t-carol",
    "schedule__reminders__create",
    { name: "report", expression: { type: "cron", cron: "0 8 * * *" }, payload: { task: "Send the report." } },
    "carol"
  );
  denied.add("carol");
  events.length = 0;
  const posts = shown("plan:t-carol").length;
  await client.schedule.getHandle(carol.scheduleId).trigger();

  await expect.poll(() => events.length, { timeout: 30_000 }).toBe(1);
  const [event] = events as [ScheduleOccurrenceEvent];
  expect(event).toMatchObject({
    type: "occurrence.failed",
    name: carol.name,
    reason: 'Scheduled execution is no longer authorized: "auth" returned null for the schedule creator.',
  });
  const occurrence = client.workflow.getHandle(event.occurrence.executionId);
  await expect.poll(async () => (await occurrence.describe()).status.name, { timeout: 20_000 }).toBe("FAILED");
  const history = await occurrence.fetchHistory();
  expect(history.events?.filter((item) => item.activityTaskScheduledEventAttributes?.activityType?.name === "dispatchScheduleOccurrence")).toHaveLength(1);
  expect(history.events?.filter((item) => item.activityTaskFailedEventAttributes != null)).toHaveLength(1);
  expect(shown("plan:t-carol")).toHaveLength(posts);
  denied.delete("carol");
});

test("named scopes store their schedules apart, and a provider of the project's own fires in the worker", async () => {
  const note = { name: "standup", expression: { type: "cron", cron: "0 9 * * *" }, payload: { note: "Standup time.", threadId: "plan:t-team" } };
  const personal = await call<ScheduleRecord>("plan:t-team", "schedule__team-notes__create", { scope: "personal", ...note });
  const team = await call<ScheduleRecord>("plan:t-team", "schedule__team-notes__create", { scope: "shared", ...note });

  const list = (scope: string, user: string) =>
    call<{ data: ScheduleRecord[] }>(`plan:t-${user}`, "schedule__team-notes__list", { scope }, user).then((page) =>
      page.data.map((record) => record.name)
    );
  expect(await list("shared", "bob")).toEqual([team.name]);
  expect(await list("personal", "bob")).toEqual([]);
  expect(await list("personal", "alice")).toEqual([personal.name]);
  expect((await temporalSchedules()).filter((id) => id.includes("standup"))).toEqual([]);

  expect(await call("plan:t-bob", "schedule__team-notes__invoke", { scope: "shared", name: team.name }, "bob")).toEqual({ accepted: true });
  await expect.poll(() => shown("plan:t-team").at(-1), { timeout: 30_000 }).toBe("You said: Standup time.");
});

test("a schedule fires at its time with no one asking", async () => {
  const posts = shown("plan:t-3").length;
  const tick = await call<ScheduleRecord>("plan:t-3", "schedule__reminders__create", {
    name: "tick",
    expression: { type: "cron", cron: "* * * * *" },
    payload: { task: "Tick." },
  });
  const created = shown("plan:t-3").length;
  expect(created).toBe(posts + 1);

  await expect.poll(() => shown("plan:t-3").at(-1), { timeout: 75_000, interval: 500 }).toBe("You said: Tick.");
  expect(await call("plan:t-3", "schedule__reminders__delete", { name: tick.name })).toEqual({ deleted: true });
}, 120_000);

test("a session that a schedule started for itself has no thread address", () => {
  const at = occurrenceHost({ registry, client, taskQueue: "teve" }, "planner");
  const addressOf = (sessionId: string, schedule?: { definition: string }) => {
    const container = new ContextContainer();
    const turn = { id: "t", auth: null, channel: "chat", now: 0, ...(schedule !== undefined && { schedule }) };
    setScheduleCaller(container, { host: at.host, sessionId, turn, auth: null, initiator: null });
    return container.get(ContinuationTokenKey);
  };
  expect(addressOf("teve:planner:chat:plan:t-1")).toBe("plan:t-1");
  expect(addressOf("teve:planner:chat:eve-scheduled-send:abc", { definition: "reminders" })).toBeUndefined();
});

test("an agent that a registry serves under another name has schedules of its own, and they fire", async () => {
  class Tenants extends AgentRegistry {
    override names(): string[] {
      return ["tenant-a", "tenant-b"];
    }
    override get(name: string) {
      const base = super.get("planner");
      return { ...base, manifest: { ...base.manifest, name } };
    }
  }
  const tenants = new Tenants(root);
  expect(await tenants.load()).toEqual([]);
  const definition = tenants.get("tenant-a").schedules.get("digests")?.definition as DefinedDynamicSchedules<{ topic: string }>;
  const alice = { attributes: {}, authenticator: "test", principalId: "alice", principalType: "user" };
  const inSessionOf = <T>(agent: string, use: (digests: Awaited<ReturnType<typeof schedules<{ topic: string }>>>) => Promise<T>) => {
    const { host } = occurrenceHost({ registry: tenants, client, taskQueue: "teve" }, agent);
    const container = new ContextContainer();
    setScheduleCaller(container, { host, sessionId: `teve:${agent}:main`, turn: undefined, auth: alice, initiator: alice });
    return contextStorage.run(container, async () => use(await schedules(definition)));
  };
  const names = (agent: string) => inSessionOf(agent, async (digests) => (await digests.list()).data.map((record) => record.name));

  const weekly = await inSessionOf("tenant-a", (digests) =>
    digests.create({ name: "weekly", expression: { type: "cron", cron: "0 9 * * 1" }, payload: { topic: "Sales" } })
  );
  expect(await names("tenant-a")).toEqual([weekly.name]);
  expect(await names("tenant-b")).toEqual([]);
  await inSessionOf("tenant-a", (digests) => digests.invoke(weekly.name));
});

test("a stored payload that breaks the definition's schema fails the occurrence with no retry", async () => {
  const at = occurrenceHost({ registry, client, taskQueue: "teve" }, "planner");
  const collection = "team/notes/shared";
  const failed = dispatchOccurrence(at, {
    collection,
    namespace: "eve-test",
    payload: {
      eve: { application: "planner", collection, version: 3 },
      envelope: {
        version: 3,
        payload: { note: 5 },
        scope: "everyone",
        principal: { type: "user", authenticator: "test", principalId: "alice" },
      },
    },
    occurrence: { executionId: "run-1", name: "standup--x", scheduleId: "s-1", scheduledAt: new Date().toISOString(), collection },
  });
  await expect(failed).rejects.toBeInstanceOf(PermanentScheduleError);
  await expect(failed).rejects.toThrow(/Invalid schedule payload/);
});

test("a schedule with a fixed cron is a Temporal Schedule, and a firing runs its prompt or its handler", async () => {
  const { fixedSchedules } = registry.get("planner");
  expect([...fixedSchedules.keys()]).toEqual(["digest", "ops/standup"]);
  expect(fixedSchedules.get("digest")).toMatchObject({ cron: "0 9 * * 1", timezone: "Europe/Paris", content: "Send the weekly digest." });

  const ids = ["teve-cron:planner:digest", "teve-cron:planner:ops/standup"];
  expect(await syncSchedules({ registry, client })).toEqual({ created: ids, updated: [], deleted: [] });
  expect(await syncSchedules({ registry, client })).toEqual({ created: [], updated: ids, deleted: [] });
  const digest = await client.schedule.getHandle("teve-cron:planner:digest").describe();
  expect(digest.spec.timezone).toBe("Europe/Paris");
  expect(digest.action).toMatchObject({ workflowType: "fixedSchedule", taskQueue: "teve", args: [{ agent: "planner", schedule: "digest" }] });
  expect(digest.info.nextActionTimes[0]?.getUTCDay()).toBe(1);

  const sessionsOf = async (name: string) => {
    const found: string[] = [];
    const query = `WorkflowId STARTS_WITH ${JSON.stringify(`teve:planner:schedule:${name}:`)}`;
    for await (const workflow of client.workflow.list({ query })) found.push(workflow.workflowId);
    return found;
  };
  await client.schedule.getHandle("teve-cron:planner:digest").trigger();
  await expect.poll(() => sessionsOf("digest"), { timeout: 30_000 }).toHaveLength(1);
  const [sessionId] = (await sessionsOf("digest")) as [string];
  const conversation = () => getMessages(client, { agent: "planner", session: sessionId.slice("teve:planner:".length) });
  await expect.poll(async () => JSON.stringify(await conversation()), { timeout: 30_000 }).toContain("You said: Send the weekly digest.");
  expect((await conversation())[0]).toEqual({ role: "user", content: "Send the weekly digest." });

  await client.schedule.getHandle("teve-cron:planner:ops/standup").trigger();
  await expect.poll(() => shown("plan:t-fixed").at(-1), { timeout: 30_000 }).toBe("You said: Standup time.");
  expect(JSON.stringify(await getMessages(client, { agent: "planner", session: "chat:plan:t-fixed" }))).toContain("Standup time.");
  expect(await say("plan:t-fixed", "On it.")).toBe("You said: On it.");
  expect(await getMessages(client, { agent: "planner", session: "chat:plan:t-fixed" })).toHaveLength(4);
});

test("the dev route runs a schedule with a fixed cron once", async () => {
  const route = createDevScheduleRoutes({ registry, client, agent: "planner" });
  const post = (path: string) => route(new Request(`http://localhost${path}`, { method: "POST" }));

  const ran = await post("/eve/v1/dev/schedules/digest");
  expect(ran?.status).toBe(200);
  const body = (await ran?.json()) as { scheduleId: string; sessionIds: string[] };
  expect(body.scheduleId).toBe("digest");
  expect(body.sessionIds).toHaveLength(1);
  expect(body.sessionIds[0]).toMatch(/^teve:planner:schedule:digest:/);

  const handled = await post("/eve/v1/dev/schedules/ops%2Fstandup");
  expect(await handled?.json()).toEqual({ scheduleId: "ops/standup", sessionIds: ["teve:planner:chat:plan:t-fixed"] });

  const unknown = await post("/eve/v1/dev/schedules/nope");
  expect(unknown?.status).toBe(404);
  expect(await unknown?.json()).toMatchObject({ availableScheduleIds: ["digest", "ops/standup"] });
  expect(await route(new Request("http://localhost/eve/v1/other", { method: "POST" }))).toBeUndefined();
});

test("a sync deletes the Temporal Schedule of a file that is gone", async () => {
  const file = path.join(root, "agents/planner/schedules/digest.md");
  const source = readFileSync(file, "utf8");
  rmSync(file);
  const without = new AgentRegistry(root);
  expect(await without.load()).toEqual([]);
  expect(await syncSchedules({ registry: without, client })).toEqual({
    created: [],
    updated: ["teve-cron:planner:ops/standup"],
    deleted: ["teve-cron:planner:digest"],
  });
  expect(await temporalSchedules()).not.toContain("teve-cron:planner:digest");
  writeFileSync(file, source);
});

test("a schedule file that teve cannot run does not load", async () => {
  const dir = path.join(root, "agents/planner/schedules");
  const errorsWith = async (file: string, source: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), source);
    const errors = await new AgentRegistry(root).load();
    rmSync(path.join(dir, file));
    return errors.join("\n");
  };
  const definition = (extra: string) => `
    import { defineDynamicSchedules } from "@nautilusengineering/teve/experimental/schedules";
    import { z } from "zod";
    export default defineDynamicSchedules({ inputSchema: z.object({}), auth: () => null, run() {}, ${extra} } as never);`;

  expect(await errorsWith("approved.ts", definition('approval: { delete: () => "user-approval" }'))).toMatch(
    /agents\/planner\/schedules\/approved\.ts sets `approval`, which teve does not support/
  );
  expect(await errorsWith("other.ts", definition('id: "reminders"'))).toMatch(/both store their schedules under the name "reminders"/);
  expect(await errorsWith("bad.ts", "export default 5;")).toMatch(/schedules\/bad\.ts must give defineSchedule\(\{ cron, content \}\)/);
  expect(await errorsWith("both.ts", 'export default { cron: "0 9 * * *", content: "Send it.", run() {} };')).toMatch(
    /pass either `content` \(a prompt\) or `run` \(a handler\), not both/
  );
  expect(await errorsWith("short.ts", 'export default { cron: "0 9 * *", content: "Send it." };')).toMatch(/`cron` must have five fields/);
  expect(await errorsWith("plain.md", "Send the digest.")).toMatch(/must start with frontmatter that has `cron`/);
  expect(await errorsWith("zone.md", "---\ncron: 0 9 * * *\ntimezone: Mars/Phobos\n---\nSend it.")).toMatch(/Invalid IANA timezone: Mars\/Phobos/);
  expect(await errorsWith("reminders.md", "---\ncron: 0 9 * * *\n---\nSend it.")).toMatch(/both have the name "reminders"/);
  expect(await errorsWith("notes.txt", "Send the digest.")).toMatch(/schedules\/notes\.txt: a schedule is a markdown file or a module/);
  const tool = path.join(root, "agents/planner/tools/schedule__reminders__create.ts");
  writeFileSync(tool, 'export default { description: "x", inputSchema: { type: "object" }, execute() {} };');
  expect((await new AgentRegistry(root).load()).join("\n")).toMatch(/has the name of a tool that teve adds for the agent's schedules/);
  rmSync(tool);
});

test("a tool file with the name of a definition's tools replaces them, and `disableTool()` removes them", async () => {
  const file = path.join(root, "agents/planner/tools/schedule__reminders.ts");
  const toolsWith = async (source: string) => {
    writeFileSync(file, source);
    const loaded = new AgentRegistry(root);
    expect(await loaded.load()).toEqual([]);
    rmSync(file);
    const agent = loaded.get("planner");
    expect(agent.schedules.has("reminders")).toBe(true);
    return agent.manifest.tools.map((entry) => entry.name).filter((name) => name.startsWith("schedule__"));
  };
  const others = ["create", "delete", "disable", "enable", "get", "invoke", "list", "update"].map(
    (operation) => `schedule__team-notes__${operation}`
  );

  expect(await toolsWith('import { disableTool } from "@nautilusengineering/teve/tools";\nexport default disableTool();')).toEqual(others);
  expect(
    await toolsWith('export default { description: "Manage reminders.", inputSchema: { type: "object" }, execute() {} };')
  ).toEqual(["schedule__reminders", ...others]);
});
