import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPayloadConverter } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/proto-utils";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { MockLanguageModelV4, MockProviderV4, convertArrayToReadableStream } from "ai/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { cancelTurn, clearSession, endSession, getMessages, getTurnState, pendingInteractions, readTask, respond, sendMessage, sessionStreamOffset, streamTurn, sessionWorkflowId, type SessionOutput } from "../src/client.js";
import { createConnectionCallbackRoutes } from "../src/connections/callback-route.js";
import { APPROVAL_TIMEOUT_MS, Interactions, type RelayRecord } from "../src/interactions.js";
import { temporalCliPath } from "../src/connect.js";
import { type AgentTask, MAX_IDLE_TASKS, TaskTable, taskOwner } from "../src/execution/tasks/table.js";
import { CHILD_ADMIT, CHILD_CLOSE, CHILD_INTERACTION, CHILD_RESPONSE, CHILD_SETTLE, TASK_BINDING_QUERY, TASK_CALL_MS, type ChildBinding, type ChildInteractionNotice, type ChildOpened } from "../src/execution/tasks/types.js";
import * as delegated from "../src/subagents/session.js";
import { type EventsPage, EVENTS_QUERY, MESSAGE_UPDATE, type MessageInput, OPEN_QUESTION_QUERY, type SessionEvent } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import type { ResolveTurn } from "../src/loader.js";
import { localToolArtifactStore } from "../src/local-tool-artifacts.js";
import { artifactScope, resolveToolArtifact } from "../src/tool-artifacts.js";
import type { delegatedCallWithoutReply } from "./fixtures/task-deadline.js";
import { copyFixture } from "./helpers.js";
import { startMcpServer } from "./mcp-server.js";
import { createMockProvider } from "./mock-model.js";

function task(id: string): AgentTask {
  return {
    binding: {
      version: 1, parent: { sessionId: "parent", callId: id }, taskId: id, childId: id,
      workflowId: `child:${id}`, parentRunId: "parent-run",
    },
    target: { name: "reviewer", agent: "internal" },
    owner: "alice", initiator: "alice", sequence: 0, touched: 0, opened: false, calls: [],
  };
}

test.each(["applied", "refused"] as const)("a late child acknowledgement reports %s after a pending receipt", async (result) => {
  const published: SessionEvent[] = [];
  const interactions = new Interactions((event) => published.push(event));
  const requester = { authenticator: "test", principalType: "user", principalId: "alice", attributes: {} };
  const interactionId = "child_interaction_late";
  const row: RelayRecord = {
    kind: "relay", requester,
    route: { admission: { binding: task("one").binding, sequence: 1, callId: "call" }, id: "late" },
    pending: {
      interactionId, turnId: "turn", subject: { turnId: "turn" }, toolName: "ask_question", input: null,
      expiresAt: 10, request: { kind: "question", prompt: "Which report?" },
    },
  };
  expect(interactions.openRelay(row)).toBe(true);
  const input = { deliveryId: "delivery", auth: requester, answers: [{ interactionId, text: "Weekly" }] };
  const { signature } = interactions.validate(input, 0);
  const receipt = await interactions.respondRelay(input, row, signature, "response", async () => "pending");
  expect(receipt).toEqual({ deliveryId: "delivery", responseIds: ["response"], pending: true });
  expect(interactions.validate(input, 0).prior).toEqual(receipt);
  expect(() => interactions.validate({ ...input, deliveryId: "duplicate" }, 0)).toThrow("still pending");
  expect(published.filter((event) => event.type === "response.settled")).toEqual([]);
  interactions.acknowledgeRelay(row, "response", result);
  interactions.acknowledgeRelay(row, "response", result);
  expect(published.filter((event) => event.type === "response.settled")).toEqual([
    { type: "response.settled", responseId: "response", outcome: result },
  ]);
});

test("task lookup checks principal, initiator, and target", () => {
  const table = new TaskTable();
  const child = task("one");
  table.admit(child, "call", 1);

  expect(table.owned("one", "alice", "alice", "reviewer")).toBe(child);
  expect(table.owned("one", "bob", "alice")).toBeUndefined();
  expect(table.owned("one", "alice", "bob")).toBeUndefined();
  expect(table.owned("one", "alice", "alice", "agent")).toBeUndefined();
});

test("only a matching live call settles and cancellation wins over a late reply", () => {
  const table = new TaskTable();
  const child = task("one");
  table.admit(child, "first", 1);
  table.admit(child, "next", 2);

  const settlement = {
    binding: child.binding, sequence: 1, callId: "first", outcome: { type: "reply", text: "ready" } as const,
  };
  expect(table.settle({ ...settlement, binding: { ...child.binding, childId: "other" } }, 3)).toBeUndefined();
  expect(table.settle(settlement, 3)).toBe(child);
  expect(table.settle(settlement, 3)).toBeUndefined();
  expect(table.end(child, "cancelled").map(({ callId }) => callId)).toEqual(["next"]);
  expect(table.settle({ ...settlement, sequence: 2, callId: "next" }, 4)).toBeUndefined();
});

test("the table evicts the oldest idle task and retains the latest sequence", () => {
  const table = new TaskTable();
  for (let index = 0; index <= MAX_IDLE_TASKS; index++) {
    const child = task(String(index));
    const call = table.admit(child, "call", 50);
    table.settle({ binding: child.binding, ...call, outcome: { type: "reply", text: "done" } }, index);
  }
  expect(table.evictionCandidates().map(({ binding }) => binding.taskId)).toEqual(["0"]);
  table.end(table.get("0")!, "cancelled");
  const next = new TaskTable(table.carry());
  expect(next.idle()).toHaveLength(MAX_IDLE_TASKS);
  expect(next.admit(next.get("1")!, "new", 52).sequence).toBe(2);
});


test("an oversized idle task table can continue and retains its newest task records", () => {
  const oldest = { ...task("old"), owner: "a".repeat(70 * 1024), touched: 1 };
  const newest = { ...task("new"), owner: "b".repeat(70 * 1024), touched: 2 };
  const table = new TaskTable({ version: 1, idle: [oldest, newest], terminal: [] });
  expect(table.canCarry()).toBe(false);
  expect(table.canCarry(true)).toBe(true);
  expect(table.carry(true).idle).toEqual([newest]);
  expect(table.idle()).toEqual([newest, oldest]);
  table.admit(newest, "outstanding", 10);
  expect(table.canCarry(true)).toBe(false);
});

type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
const alice = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "one" } };
const bob = { ...alice, attributes: { tenant: "two" } };
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

describe("managed tasks on a native session", () => {
  let root: string;
  let env: TestWorkflowEnvironment;
  let worker: Worker;
  let mcp: Awaited<ReturnType<typeof startMcpServer>>;
  let running: Promise<void>;
  let nextCall = 0;
  const resolutions: ResolveTurn[] = [];
  let registry: AgentRegistry;
  let storage: { project: string; store: ReturnType<typeof localToolArtifactStore> };
  let admissionGate: { binding: ChildBinding; release: () => void } | undefined;
  const taskCancelReady = Promise.withResolvers<void>();
  let releaseTaskCancel: (() => void) | undefined;
  let releaseOverflowParent: (() => void) | undefined;
  const overflowPrompts: string[][] = [];
  const memoryPrompts: string[][] = [];
  const memoryCapture = Promise.withResolvers<string>();
  const parallelSystems: string[] = [];
  const parallelTaskNotes: string[] = [];
  const budgetPrompts: string[][] = [];
  const heldSteer = Promise.withResolvers<void>();
  const unreadResultStep = Promise.withResolvers<void>();
  const childStarts = new Map<string, PromiseWithResolvers<void>>();
  const childReleases = new Map<string, () => void>();
  const waitForChild = (message: string) => {
    if (childReleases.has(message)) return Promise.resolve();
    const started = childStarts.get(message) ?? Promise.withResolvers<void>();
    childStarts.set(message, started);
    return started.promise;
  };
  const childMock = createMockProvider().model;
  const rootModel = new MockLanguageModelV4({
    async doStream(options) {
      const users = options.prompt.flatMap((message) => message.role === "user"
        ? message.content.flatMap((part) => part.type === "text" ? [part.text] : [])
        : []);
      if (users.at(-1)?.startsWith("say ") || users.at(-1)?.startsWith("call bash ")) return await childMock.doStream(options);
      const childCommand = users.findLast((text) => text.startsWith("root:") || text.startsWith("delegate:") || text === "other");
      const prompt = JSON.stringify(options.prompt);
      const taskIds = [...prompt.matchAll(/Started task ([a-f0-9-]{36})/g)].map((match) => match[1]!);
      const taskResults = users.filter((text) => text.startsWith("<task_result"));
      const call = (toolName: string, input: unknown): Part =>
        ({ type: "tool-call", toolName, toolCallId: `task-test-call-${++nextCall}`, input: JSON.stringify(input) });
      const command = childCommand?.slice(childCommand.indexOf(":") + 1) ?? "";
      if (command === "parallel") {
        parallelSystems.push(JSON.stringify(options.prompt.filter(({ role }) => role === "system")));
        parallelTaskNotes.push(...users.filter((text) => text.startsWith("[Tasks]")));
      }
      if (command === "hold-memory") memoryPrompts.push(users);
      if (command === "hold-budget") budgetPrompts.push(users);
      if (command === "hold-cancel-steer" && users.includes("keep this message")) {
        heldSteer.resolve();
        return await childMock.doStream({
          ...options,
          prompt: [{ role: "user", content: [{ type: "text", text: "hang" }] }],
        });
      }
      const correction = users.find((text) => text === "correct");
      const stop = users.find((text) => text === "cancel task");
      const wait = users.find((text) => text === "wait");
      const calls: Part[] = [];
      let text = "Working on it.";
      if (childCommand === "other") text = "Other tenant's turn.";
      else if (command === "unread-cancel" || command === "unread-fail") {
        const nextTurn = users.includes("resume unread results");
        if (nextTurn) text = taskResults.join(" ");
        else if (taskIds.length === 0) {
          calls.push(call("reviewer", { message: "hold-" + command + "-done" }),
            call("reviewer", { message: "hold-" + command + "-working" }));
        } else if (taskResults.length > 0) {
          if (command === "unread-fail") throw new Error("Model failed while reading the result.");
          await new Promise<void>((resolve) => {
            unreadResultStep.resolve();
            options.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      }
      else if (command === "parallel" && taskResults.length >= 2) {
        text = taskResults.join(" ");
      } else if (command === "parallel" && !prompt.includes("hold-first")) {
        calls.push(call("reviewer", { message: "hold-first" }), call("agent", { message: "say second result" }));
      } else if (command === "overflow") {
        overflowPrompts.push(taskResults);
        if (taskIds.length === 0) {
          for (let i = 0; i < 6; i++) calls.push(call("reviewer", { message: `hold-overflow-${i}` }));
        } else if (overflowPrompts.length === 2) {
          await new Promise<void>((resolve) => { releaseOverflowParent = resolve; });
        } else text = "Results received.";
      } else if (command === "sandbox-media" && taskIds.length === 0) {
        calls.push(call("sandboxed", { message: 'call snapshot {"sandbox":true}' }));
      } else if (command === "orphan-relay" && taskIds.length === 0) {
        calls.push(call("sandboxed", { message: "prepare orphan relay" }));
      } else if (command === "fill-relays" && taskIds.length === 0) {
        calls.push(call("reviewer", { message: "sixteen approvals" }), call("reviewer", { message: "hold-relay-overflow" }));
      } else if (command === "cancel-forwarded") {
        if (taskIds.length === 0) calls.push(call("reviewer", { message: 'call ask_question {"question":"Which report?"}' }));
        else if (!prompt.includes('"toolName":"eve__task_cancel"')) {
          await new Promise<void>((resolve) => {
            releaseTaskCancel = resolve;
            taskCancelReady.resolve();
            options.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
          });
          calls.push(call("eve__task_cancel", { taskId: taskIds[0] }));
        }
      } else if (command === "confer") {
        if (prompt.includes('"toolName":"confer"')) text = prompt.includes('"status":"cancelled"') ? "Moved on." : "Answered.";
        else calls.push(call("confer", {}));
      } else if (command === "ask-working" && taskIds.length === 0) {
        calls.push(call("reviewer", { message: "hold-ask-working" }));
      } else if (command === "ask-working" && !prompt.includes('"toolName":"ask"')) {
        calls.push(call("ask", {}));
      } else if (command === "short" && taskIds.length === 0) {
        calls.push(call("short", { message: "say short child" }));
      } else if (command === "isolated" && !prompt.includes("touch root-only")) {
        calls.push(call("bash", { command: "touch root-only" }));
      } else if (command === "isolated" && !prompt.includes("test ! -e root-only")) {
        calls.push(call("agent", { message: 'call bash {"command":"test ! -e root-only && touch delegated-sandbox-marker && echo isolated"}' }));
      } else if (command === "resume" && !prompt.includes("resumed request")) {
        calls.push(call("reviewer", { message: "resumed request", taskId: taskIds[0] }));
      } else if (stop && taskIds[0] && !prompt.includes('"toolName":"eve__task_cancel"')) {
        calls.push(call("eve__task_cancel", { taskId: taskIds[0] }));
      } else if (stop && prompt.includes('"toolName":"eve__task_cancel"')) {
        text = "Stopped the child.";
      } else if (wait && !prompt.includes('"toolName":"eve__task_wait"')) {
        calls.push(call("eve__task_wait", { timeoutSeconds: 1 }));
      } else if (correction && taskIds[0] && !prompt.includes("correction request")) {
        calls.push(call("reviewer", { message: "correction request", taskId: taskIds[0] }));
      } else if (taskResults.length > 0 && (command !== "resume" || taskResults.some((result) => result.includes("resumed request")))) {
        text = taskResults.join(" ");
      } else if (childCommand?.startsWith("delegate:") && taskIds.length === 0) {
        calls.push(call("reviewer", { message: command }));
      }
      return { stream: convertArrayToReadableStream<Part>([
        { type: "stream-start", warnings: [] },
        ...(calls.length > 0 ? calls : [
          { type: "text-start", id: "response" } as const,
          { type: "text-delta", id: "response", delta: text } as const,
          { type: "text-end", id: "response" } as const,
        ]),
        { type: "finish", finishReason: { unified: calls.length > 0 ? "tool-calls" : "stop", raw: undefined }, usage },
      ]) };
    },
  });
  const specialistModel = new MockLanguageModelV4({
    async doStream(options) {
      const last = options.prompt.at(-1);
      const text = last?.role === "user" ? last.content.find((part) => part.type === "text")?.text : undefined;
      const empty = options.prompt.find((message) => message.role === "user" &&
        message.content.some((part) => part.type === "text" && part.text.startsWith("empty-response-")));
      if (empty) {
        const unified = JSON.stringify(empty).includes("empty-response-length") ? "length" : "stop";
        return { stream: convertArrayToReadableStream<Part>([{ type: "finish", finishReason: { unified, raw: undefined }, usage }]) };
      }
      if (options.prompt.some((message) => message.role === "user" &&
          message.content.some((part) => part.type === "text" && part.text === "prepare orphan relay"))) {
        const prompt = JSON.stringify(options.prompt);
        const command = !prompt.includes("touch orphan-relay-marker") ? 'call bash {"command":"touch orphan-relay-marker"}'
          : !prompt.includes('"toolName":"gated"') ? "call gated {}" : "say Finished";
        return await childMock.doStream({
          ...options, prompt: [{ role: "user", content: [{ type: "text", text: command }] }],
        });
      }
      if (text?.startsWith("hold-")) {
        await new Promise<void>((resolve) => {
          const done = () => {
            childReleases.delete(text);
            options.abortSignal?.removeEventListener("abort", done);
            resolve();
          };
          childReleases.set(text, done);
          childStarts.get(text)?.resolve();
          childStarts.delete(text);
          options.abortSignal?.addEventListener("abort", done, { once: true });
          if (options.abortSignal?.aborted) done();
        });
      }
      if (text === "sixteen approvals" || text === "hold-relay-overflow") {
        const count = text === "sixteen approvals" ? 16 : 1;
        return { stream: convertArrayToReadableStream<Part>([
          { type: "stream-start", warnings: [] },
          ...Array.from({ length: count }, (_, index): Part => ({
            type: "tool-call", toolName: "gated", toolCallId: `approval-${index}`, input: "{}",
          })),
          { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
        ]) };
      }
      if (text === "hold-shared" || text === "hold-steer") {
        return { stream: convertArrayToReadableStream<Part>([
          { type: "stream-start", warnings: [] },
          { type: "tool-call", toolName: text === "hold-shared" ? "who" : "no_reply", toolCallId: "before-correction", input: "{}" },
          { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
        ]) };
      }
      if (text?.startsWith("hold-overflow-")) {
        const size = text.endsWith("-0") ? 54 * 1024 : 10 * 1024;
        return await childMock.doStream({
          ...options,
          prompt: [{ role: "user", content: [{ type: "text", text: `say ${text}\n${"é".repeat(size / 2)}` }] }],
        });
      }
      const opening = options.prompt.findLast((message) => message.role === "user");
      if (opening?.role === "user" && opening.content.some((part) => part.type === "text" && part.text === "hold-first")) {
        const count = options.prompt.filter((message) => message.role === "tool").length;
        const response: Part[] = count < 3
          ? [{ type: "tool-call", toolName: "who", toolCallId: `child-first-${count}`, input: "{}" }]
          : [{ type: "text-start", id: "text" }, { type: "text-delta", id: "text", delta: "You said: hold-first" }, { type: "text-end", id: "text" }];
        return { stream: convertArrayToReadableStream<Part>([
          { type: "stream-start", warnings: [] }, ...response,
          { type: "finish", finishReason: { unified: count < 3 ? "tool-calls" : "stop", raw: undefined }, usage },
        ]) };
      }
      return await childMock.doStream(options);
    },
  });

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    root = copyFixture("reply-to");
    const main = path.join(root, "agents", "main");
    writeFileSync(path.join(main, "agent.ts"), 'export default { model: "task-root", maxSteps: 16 };');
    writeFileSync(path.join(main, "sandbox.ts"), `
      import { defineSandbox } from "@nautilusengineering/teve/sandbox";
      import { JustBashSandbox } from "@nautilusengineering/teve/sandbox/just-bash";
      export const environment = JustBashSandbox.environment();
      export default defineSandbox(() => environment.open());
    `);
    writeFileSync(path.join(main, "tools", "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
    writeFileSync(path.join(main, "tools", "ask.ts"),
      'export default { description: "Ask the person.", inputSchema: { type: "object" }, endsTurn: true, execute: () => "asked" };');
    writeFileSync(path.join(main, "tools", "confer.ts"), `
      import { defineWorkflowTool } from "@nautilusengineering/teve/tools";
      export default defineWorkflowTool({
        description: "Ask the person for a decision.", inputSchema: { type: "object" },
        execute: (input, ctx) => ctx.ask({ prompt: "Enable it?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }),
      });
    `);
    const child = path.join(main, "subagents", "reviewer");
    mkdirSync(path.join(child, "tools"), { recursive: true });
    writeFileSync(path.join(child, "agent.ts"), 'export default { model: "task-child", description: "Review work" };');
    writeFileSync(path.join(child, "tools", "gated.ts"), `
      import { always } from "@nautilusengineering/teve/tools/approval";
      export default {
        description: "A protected action", inputSchema: { type: "object" }, approval: always(),
        execute() {
          const key = Symbol.for("teve.test.child-approved");
          globalThis[key] = (globalThis[key] || 0) + 1;
          return { approved: true };
        },
      };
    `);
    writeFileSync(path.join(child, "tools", "no_reply.ts"), 'export { default } from "@nautilusengineering/teve/tools/no_reply";');
    writeFileSync(path.join(child, "tools", "ask_question.ts"), 'export { default } from "@nautilusengineering/teve/tools/ask_question";');
    writeFileSync(path.join(child, "tools", "who.ts"), `
      export default { description: "Read session identity", inputSchema: { type: "object" }, execute(input, ctx) {
        if (input.wrapper) return { inlineAuthResult: "v2", error: "A field in the data", output: { value: 20 } };
        return { caller: ctx.session.auth.current?.principalId, tenant: ctx.session.auth.current?.attributes.tenant,
          initiator: ctx.session.auth.initiator?.principalId, parent: ctx.session.parent };
      } };
    `);
    writeFileSync(path.join(child, "tools", "inline_sign_in.ts"), `
      import { ConnectionAuthorizationRequiredError } from "@nautilusengineering/teve/connections";
      export default {
        description: "A tool that needs a sign-in.", inputSchema: { type: "object" },
        async execute(_, ctx) {
          await ctx.getToken({
            principalType: "user",
            getToken() {
              if (globalThis[Symbol.for("teve.test.child-inline-granted")]) return { token: "test-token" };
              throw new ConnectionAuthorizationRequiredError("tracker");
            },
            startAuthorization({ callbackUrl }) {
              globalThis[Symbol.for("teve.test.child-sign-in")] = callbackUrl;
              return { challenge: { url: "https://tracker.test/inline" } };
            },
            completeAuthorization({ callback }) {
              if (callback.params.code !== "good") throw new Error("Invalid callback.");
              globalThis[Symbol.for("teve.test.child-inline-granted")] = true;
              return { token: "test-token" };
            }
          }, { authKey: "tracker", connection: { url: "https://tracker.test" } });
          return { connected: true };
        },
      };
    `);
    writeFileSync(path.join(child, "tools", "snapshot.ts"), `
      import { defineTool, toolOutput, toolOutputPart } from "@nautilusengineering/teve/tools";
      export default defineTool({
        description: "Return a tiny image.", inputSchema: { type: "object" },
        async execute(input, ctx) {
          if (input.sandbox) {
            const sandbox = await ctx.getSandbox();
            await sandbox.writeTextFile({ path: "delegated-media-marker", content: "child file" });
          }
          return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=";
        },
        toModelOutput: (output) => toolOutput.content([toolOutputPart.file(output, { mediaType: "image/png" })]),
      });
    `);
    const short = path.join(main, "subagents", "short");
    mkdirSync(short, { recursive: true });
    writeFileSync(path.join(short, "agent.ts"), 'export default { model: "task-child", description: "Short task", sessionTimeout: "5 minutes" };');
    mcp = await startMcpServer(new Set(["test-token"]));
    mkdirSync(path.join(child, "connections"), { recursive: true });
    writeFileSync(path.join(child, "connections", "tracker.ts"), `
      import {
        ConnectionAuthorizationRequiredError, defineInteractiveAuthorization, defineMcpClientConnection,
      } from "@nautilusengineering/teve/connections";
      export default defineMcpClientConnection({
        url: ${JSON.stringify(mcp.url)},
        description: "A test connection that needs sign-in.",
        auth: defineInteractiveAuthorization({
          getToken() { throw new ConnectionAuthorizationRequiredError("tracker"); },
          startAuthorization({ callbackUrl }) {
            globalThis[Symbol.for("teve.test.child-sign-in")] = callbackUrl;
            return { challenge: { url: "https://tracker.test/connect" } };
          },
          completeAuthorization() { throw new Error("The child attempted to finish authorization."); },
        }),
      });
    `);
    const sandboxed = path.join(main, "subagents", "sandboxed");
    cpSync(child, sandboxed, { recursive: true });
    cpSync(path.join(main, "sandbox.ts"), path.join(sandboxed, "sandbox.ts"));
    writeFileSync(path.join(sandboxed, "tools", "bash.ts"), 'export { default } from "@nautilusengineering/teve/tools/bash";');
    const cli = temporalCliPath();
    env = await TestWorkflowEnvironment.createLocal({
      server: {
        ...(cli ? { executable: { type: "existing-path", path: cli } } : {}),
        extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=50"],
      },
    });
    const budget = path.join(root, "agents", "budget");
    cpSync(main, budget, { recursive: true });
    writeFileSync(path.join(budget, "agent.ts"), 'export default { model: "task-root", maxSteps: 3 };');
    vi.stubGlobal("teveTestCaptureHeldMemory", memoryCapture.resolve);
    writeFileSync(path.join(main, "memory.ts"), `
      import { defineMemory } from "@nautilusengineering/teve";
      export default defineMemory({
        scope: "tasks",
        provider: {
          recall: { "turn.started": ({ messages }) => JSON.stringify(messages).includes("delegate:hold-memory")
            ? { messages: [{ content: "Remember the live dashboard." }] } : { messages: [] } },
          capture: { "turn.completed": ({ messages }) => {
            if (JSON.stringify(messages).includes("delegate:hold-memory")) {
              globalThis.teveTestCaptureHeldMemory(JSON.stringify(messages));
            }
          } },
        },
      });
    `);
    registry = new class extends AgentRegistry {
      override resolve(name: string, at: ResolveTurn) {
        if (at.sessionId.startsWith("teve:task:")) resolutions.push(at);
        return super.resolve(name, at);
      }
    }(root);
    registry.publicUrl = "https://task-test.example";
    expect(await registry.load()).toEqual([]);
    storage = { project: "tasks", store: localToolArtifactStore(path.join(root, ".teve", "artifacts")) };
    const original = delegated.delegatedActivities;
    vi.spyOn(delegated, "delegatedActivities").mockImplementation((...args) => {
      const activities = original(...args);
      return {
        ...activities,
        async admitChild(...admission) {
          if (admission[1].message === "hold-admission-cancel") {
            await new Promise<void>((release) => { admissionGate = { binding: admission[1].binding, release }; });
          }
          return await activities.admitChild(...admission);
        },
      };
    });
    worker = await createTeveWorker({
      root, registry, connection: env.nativeConnection, toolArtifacts: storage,
      provider: new MockProviderV4({ languageModels: { "task-root": rootModel, "task-child": specialistModel } }),
    });
    running = worker.run();
  });

  afterAll(async () => {
    admissionGate?.release();
    releaseOverflowParent?.();
    releaseTaskCancel?.();
    for (const release of childReleases.values()) release();
    worker?.shutdown();
    await running;
    await env?.teardown();
    await mcp?.close();
    storage?.store.close();
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const send = async (session: string, text: string, auth = alice, onEvent?: (event: SessionOutput) => void, agent = "main", approvals = false) => {
    const output: SessionOutput[] = [];
    for await (const event of sendMessage(env.client, { agent, session, auth, text, approvals })) {
      output.push(event);
      onEvent?.(event);
    }
    return output;
  };
  const parent = (session: string) => env.client.workflow.getHandle(sessionWorkflowId({ agent: "main", session }));
  const nextRun = async (session: string, runId: string) =>
    (await env.client.workflow.getHandle(parent(session).workflowId, runId).fetchHistory()).events?.at(-1)
      ?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
  const post = (session: string, text: string, auth = alice, agent = "main") =>
    env.client.workflow.getHandle(sessionWorkflowId({ agent, session })).startUpdate(MESSAGE_UPDATE, {
    args: [{ id: crypto.randomUUID(), text, auth }], waitForStage: "ACCEPTED",
  });
  const bindingFor = async (session: string, opened: ChildOpened, auth = alice) =>
    await parent(session).query<{ binding: ChildBinding; status: string } | undefined, [{ callId: string; childId: string; owner: string }]>(TASK_BINDING_QUERY, {
      callId: opened.owner.callId, childId: opened.sessionId, owner: taskOwner(auth),
    });
  const childEvents = (binding: ChildBinding) =>
    env.client.workflow.getHandle(binding.workflowId).query<EventsPage, [number]>(EVENTS_QUERY, 0);
  const sawHold = (outputs: SessionOutput[]) => outputs.some((event) => event.type === "text.delta" && event.text.includes("Working on it"));

  test.each([["stop", 4], ["length", 2]] as const)("an empty delegated %s retries just the model activity", async (reason, attempts) => {
    const session = `empty-response-${reason}`;
    const output = await send(session, `delegate:${session}`);
    expect(output.filter((event) => event.type === "call.started")).toHaveLength(1);
    expect(output.filter((event) => event.type === "call.settled")).toMatchObject([{ outcome: "failed" }]);
    const calls = specialistModel.doStreamCalls.filter(({ prompt }) => JSON.stringify(prompt).includes(session));
    expect(calls).toHaveLength(attempts);
    expect(JSON.stringify(calls[0]!.prompt)).not.toContain("Do not repeat writes");
    for (const retry of calls.slice(1)) {
      expect(JSON.stringify(retry.prompt).match(/Do not repeat writes/g)).toHaveLength(1);
      if (reason === "length") expect(retry.reasoning).toBe("low");
    }
  });

  test("parallel children hold the turn, separate receipts from replies, and resume across runs", async () => {
    const session = "parallel";
    const observed: SessionOutput[] = [];
    const sent = send(session, "root:parallel", alice, (event) => observed.push(event));
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    await waitForChild("hold-first");
    expect(observed.some((event) => event.type === "turn.end")).toBe(false);
    const original = (await parent(session).describe()).runId;
    const reviewerOpened = observed.find((event) => event.type === "child.opened" && event.name === "reviewer") as ChildOpened;
    const live = (await bindingFor(session, reviewerOpened))!.binding;
    await expect.poll(() => getTurnState(env.client, { agent: "main", session }), { timeout: 10_000 }).toEqual({
      status: "paused", turnId: "turn_0", caller: { id: "alice", type: "user" },
      waitingOn: ["tasks"], workingTasks: [{ id: live.taskId, tool: "reviewer" }],
    });
    const childHandle = env.client.workflow.getHandle(live.workflowId);
    const originalChild = env.client.workflow.getHandle(live.workflowId, (await childHandle.describe()).runId);
    childReleases.get("hold-first")!();
    const output = await sent;
    expect(output.filter((event) => event.type === "task.started")).toHaveLength(2);
    const starts = output.flatMap((event) => event.type === "call.started" ? [event.callId] : []);
    const settlements = output.flatMap((event) => event.type === "call.settled" ? [event.callId] : []);
    expect(starts).toHaveLength(2);
    expect(new Set(starts).size).toBe(2);
    expect(settlements.toSorted()).toEqual(starts.toSorted());
    expect(parallelSystems[0]).not.toContain("Don't redo work you delegated.");
    expect(parallelSystems.at(-1)).toContain("Don't redo work you delegated.");
    expect(parallelTaskNotes.some((note) => /<tasks>\n<task id="[^"]+" tool="reviewer" status="working"\/>/.test(note))).toBe(true);
    expect(parallelTaskNotes.at(-1)).toContain("<idle>");
    const opened = output.filter((event) => event.type === "child.opened");
    expect(opened).toHaveLength(2);
    expect(output.filter((event) => event.type === "tool.result")).toEqual([
      expect.objectContaining({ output: expect.stringMatching(/^Started task /) }),
      expect.objectContaining({ output: expect.stringMatching(/^Started task /) }),
    ]);
    expect(output.filter((event) => event.type === "call.settled")).toEqual(expect.arrayContaining([
      expect.objectContaining({ outcome: "completed", output: "You said: hold-first" }),
      expect.objectContaining({ outcome: "completed", output: "second result" }),
    ]));
    expect(output.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("<task_result") });

    await expect.poll(() => nextRun(session, original), { timeout: 10_000 }).toBeTruthy();
    const reviewer = opened.find((event) => event.name === "reviewer")!;
    const previous = await bindingFor(session, reviewer);
    expect(previous?.status).toBe("idle");
    const nextChildRun = async () => (await originalChild.fetchHistory()).events?.at(-1)
      ?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
    await expect.poll(nextChildRun, { timeout: 5_000 }).toBeTruthy();
    const continuedChild = env.client.workflow.getHandle(previous!.binding.workflowId);
    await continuedChild.signal(CHILD_ADMIT, null);
    await continuedChild.signal(CHILD_CLOSE, { version: 1 });
    await parent(session).signal(CHILD_SETTLE, null);
    await continuedChild.signal(CHILD_ADMIT, {
      binding: previous!.binding, sequence: 1, callId: reviewer.owner.callId, message: "duplicate admission", auth: alice,
    });
    const resumed = await send(session, "root:resume");
    expect(resumed.some((event) => event.type === "child.opened")).toBe(false);
    expect(resumed).toContainEqual(expect.objectContaining({ type: "call.settled", output: "You said: resumed request" }));
    const messages = (await childEvents(previous!.binding)).events.flatMap(([, event]) =>
      event.type === "message.user" ? [event.text] : []);
    expect(messages).toEqual(["hold-first", "resumed request"]);

    if (process.env.TEVE_RECORD_T5 === "1") {
      const after = env.client.workflow.getHandle(parent(session).workflowId, (await nextRun(session, original)) ?? undefined);
      const childAfter = env.client.workflow.getHandle(live.workflowId, (await nextChildRun())!);
      writeFileSync(new URL("./fixtures/histories/t5-child-continued.json", import.meta.url), historyToJSON(await childAfter.fetchHistory()));
      for (const [index, handle] of [env.client.workflow.getHandle(parent(session).workflowId, original), after].entries()) {
        writeFileSync(new URL(`./fixtures/histories/t5-with-tasks-${index + 1}.json`, import.meta.url), historyToJSON(await handle.fetchHistory()));
      }
    }
  }, 25_000);

  test("every child result reaches the model in order across the step budget", async () => {
    const observed: SessionOutput[] = [];
    const sent = send("overflow", "root:overflow", alice, (event) => observed.push(event));
    await expect.poll(() => releaseOverflowParent !== undefined && childReleases.size === 6, { timeout: 10_000 }).toBe(true);
    for (const release of childReleases.values()) release();
    const settled = () => observed.filter((event) => event.type === "call.settled");
    await expect.poll(() => settled().length, { timeout: 10_000 }).toBe(6);
    releaseOverflowParent!();
    expect((await sent).at(-1)).toMatchObject({ type: "turn.end", text: "Results received." });
    const order = settled().map((event) => "taskId" in event ? event.taskId : undefined);
    const firstAppearance = [...new Set(overflowPrompts.flatMap((results) =>
      results.map((result) => /id="([^"]+)"/.exec(result)![1])))];
    expect(firstAppearance).toEqual(order);
    const large = overflowPrompts.flat().find((result) => result.includes("hold-overflow-0"))!;
    expect(Buffer.byteLength(large)).toBeGreaterThan(50 * 1024 - 10);
    expect(large).toMatch(/>hold-overflow-0\né+\n\[truncated: \d+ UTF-16 code units omitted. Use read_task to read the rest.\]/);
    const taskId = /id="([^"]+)"/.exec(large)![1]!;
    const read = { agent: "main", session: "overflow", taskId, auth: alice };
    let snapshot = await readTask(env.client, read);
    expect(snapshot.next).toBeDefined();
    let fullReply = "";
    while (true) {
      expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(32 * 1024);
      for (const [, event] of snapshot.events) {
        if (event.type === "turn.end") fullReply += event.text;
      }
      if (snapshot.next === undefined) break;
      snapshot = await readTask(env.client, { ...read, cursor: snapshot.next });
    }
    expect(fullReply).toBe(`hold-overflow-0\n${"é".repeat(27 * 1024)}`);
  }, 25_000);

  test("a same-principal correction joins the held turn and a different tenant waits", async () => {
    const session = "steer";
    const observed: SessionOutput[] = [];
    const initial = send(session, "delegate:hold-steer", alice, (event) => observed.push(event));
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const other = await post(session, "other", bob);
    const wait = await post(session, "wait");
    await expect.poll(() => observed.some((event) => event.type === "tool.result" && event.tool === "eve__task_wait"), { timeout: 5_000 }).toBe(true);
    expect(observed).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "eve__task_wait",
      output: "Stopped waiting after 1s; 1 task is still working. Its result arrives before your turn ends; wait again only if you need it now." }));
    const correction = await post(session, "correct");
    await expect.poll(() => observed.some((event) => event.type === "tool.result" && typeof event.output === "string" && event.output.startsWith("Sent to task ")), { timeout: 5_000 }).toBe(true);
    expect(observed.some((event) => event.type === "message.user" && event.text === "other")).toBe(false);
    childReleases.get("hold-steer")!();
    const outcome = await initial;
    expect(outcome.filter((event) => event.type === "call.settled")).toMatchObject([
      { outcome: "completed", output: "" },
      { outcome: "completed", output: "You said: correction request" },
    ]);
    expect(await wait.result()).toMatchObject({ type: "reply" });
    expect(await correction.result()).toMatchObject({ type: "reply" });
    expect(await other.result()).toEqual({ type: "reply", text: "Other tenant's turn." });
  }, 25_000);

  test("a retaining message joins a task turn as input, and waits while an approval is open", async () => {
    const retain = (session: string, text: string) =>
      parent(session).startUpdate(MESSAGE_UPDATE, {
        args: [{ id: crypto.randomUUID(), text, auth: bob, turnPolicy: "steer", retainTurnCaller: true }],
        waitForStage: "ACCEPTED",
      });
    const observed: SessionOutput[] = [];
    const initial = send("retain", "delegate:hold-retain", alice, (event) => observed.push(event));
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const joined = await retain("retain", "correct");
    await expect.poll(() => observed.some((event) => event.type === "message.user" && event.text === "correct"), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => observed.some((event) => event.type === "tool.result" && typeof event.output === "string" && event.output.startsWith("Sent to task ")), { timeout: 5_000 }).toBe(true);
    childReleases.get("hold-retain")!();
    expect((await initial).flatMap((event) => event.type === "call.settled" && "output" in event ? [event.output] : [])).toContain("You said: correction request");
    expect(await joined.result()).toMatchObject({ type: "reply" });

    const ref = { agent: "main", session: "retain-approval" };
    const paused = await send(ref.session, "delegate:call gated {}", alice, undefined, "main", true);
    const opened = paused.find((event) => event.type === "interaction.opened")!;
    const waiting = await retain(ref.session, "other");
    expect(await pendingInteractions(env.client, ref, alice)).toEqual([
      expect.objectContaining({ interactionId: opened.interactionId }),
    ]);
    await respond(env.client, { ...ref, auth: alice, answers: [{ interactionId: opened.interactionId, optionId: "deny" }] });
    expect(await waiting.result()).toEqual({ type: "reply", text: "Other tenant's turn." });
  }, 25_000);

  test("a message that retains its own principal withdraws a question, never answers it, and keeps others out", async () => {
    const session = "retain-question";
    const ref = { agent: "main", session };
    const question = () => parent(session).query<string | null>(OPEN_QUESTION_QUERY);
    const follow = (text: string, auth: typeof alice, retainTurnCaller: MessageInput["retainTurnCaller"]) =>
      parent(session).startUpdate(MESSAGE_UPDATE, {
        args: [{ id: crypto.randomUUID(), text, auth, turnPolicy: "steer", retainTurnCaller }],
        waitForStage: "ACCEPTED",
      });
    const observed = await send(session, "root:confer");
    expect(observed).toContainEqual(expect.objectContaining({ type: "question.asked", tool: "confer" }));
    const opened = await question();
    expect(opened).toBeTruthy();

    const nextRequest = { ...alice, attributes: { ...alice.attributes, request: "two" } };
    const carol = await follow("other", { ...nextRequest, principalId: "carol" }, "principal");
    const anyone = await follow("other", nextRequest, true);
    expect(await question()).toBe(opened);

    const offset = await sessionStreamOffset(env.client, ref);
    const moved = await follow("yes", nextRequest, "principal");
    expect(await moved.result()).toEqual({ type: "reply", text: "Moved on." });
    const events = (await parent(session).query<EventsPage, [number]>(EVENTS_QUERY, offset)).events.map(([, event]) => event);
    expect(events).toContainEqual(expect.objectContaining({ type: "message.user", text: "yes" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "confer", output: { status: "cancelled" } }));
    expect(await question()).toBeNull();
    for (const waiting of [carol, anyone]) expect(await waiting.result()).toEqual({ type: "reply", text: "Other tenant's turn." });
    if (process.env.TEVE_RECORD_RETAIN_QUESTION === "1") {
      writeFileSync(new URL("./fixtures/histories/retain-past-own-question.json", import.meta.url), historyToJSON(await parent(session).fetchHistory()));
    }
  }, 25_000);

  test("a held message stays in the conversation after its model step is cancelled", async () => {
    const session = "cancel-steer";
    const ref = { agent: "main", session };
    const observed: SessionOutput[] = [];
    const sent = send(session, "delegate:hold-cancel-steer", alice, (event) => observed.push(event));
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const steered = await post(session, "keep this message");
    await heldSteer.promise;
    expect(await cancelTurn(env.client, ref)).toEqual({ status: "accepted" });
    expect(await steered.result()).toEqual({ type: "cancelled" });
    expect((await sent).at(-1)?.type).toBe("turn.cancelled");
    const messages = await getMessages(env.client, ref);
    expect(messages.filter((message) => message.role === "user" && JSON.stringify(message).includes("keep this message"))).toHaveLength(1);
  }, 15_000);

  test.each(["cancel", "fail"])("a %s keeps the unread task result and reports stopped work", async (ending) => {
    const session = `unread-${ending}`;
    const ref = { agent: "main", session };
    const done = "hold-" + session + "-done";
    const working = "hold-" + session + "-working";
    const held = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<ChildOpened>();
    let workingCallId: string | undefined;
    const active = send(session, "root:" + session, alice, (event) => {
      if (sawHold([event])) held.resolve();
      if (event.type === "tool.call" && event.tool === "reviewer" && (event.input as { message?: string }).message === working) workingCallId = event.callId;
      if (event.type === "child.opened" && event.owner.callId === workingCallId) opened.resolve(event);
    });
    const child = await Promise.race([
      Promise.all([held.promise, opened.promise, waitForChild(done), waitForChild(working)])
        .then(async ([, childOpened]) => {
          const { binding } = (await bindingFor(session, childOpened))!;
          return env.client.workflow.getHandle(binding.workflowId);
        }),
      active.then(() => { throw new Error("The parent stopped before both children were held."); }),
    ]);
    childReleases.get(done)!();
    if (ending === "cancel") {
      await Promise.race([
        unreadResultStep.promise,
        active.then(() => { throw new Error("The parent stopped before reading the task result."); }),
      ]);
      expect(await cancelTurn(env.client, { ...ref, auth: alice })).toEqual({ status: "accepted" });
    }
    expect((await active).at(-1)?.type).toBe(ending === "cancel" ? "turn.cancelled" : "turn.error");
    await child.result();
    expect(childReleases.has(working)).toBe(false);
    const next = await send(session, "resume unread results");
    expect(next.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining(done) });
    expect(next.at(-1)).toMatchObject({ text: expect.stringContaining("The delegated turn was cancelled.") });
    const messages = await getMessages(env.client, ref);
    expect(messages.filter((message) => message.role === "user" && JSON.stringify(message).includes("<task_result"))).toHaveLength(2);
  });

  test("a held turn retains recalled memory and captures all its segments", async () => {
    const observed: SessionOutput[] = [];
    const sent = send("held-memory", "delegate:hold-memory", alice, (event) => observed.push(event));
    await Promise.all([waitForChild("hold-memory"), expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true)]);
    childReleases.get("hold-memory")!();
    expect((await sent).at(-1)?.type).toBe("turn.end");
    expect(memoryPrompts.length).toBeGreaterThanOrEqual(3);
    for (const users of memoryPrompts) expect(users.some((text) => text.includes("Remember the live dashboard."))).toBe(true);
    const captured = await memoryCapture.promise;
    expect(captured).toContain('"toolName":"reviewer"');
    expect(captured).toContain("Working on it.");
    expect(captured).toContain("<task_result");
    expect(captured).not.toContain("Remember the live dashboard.");
  }, 15_000);

  test("a held turn enforces one step budget across its segments", async () => {
    const session = "held-budget";
    const observed: SessionOutput[] = [];
    const sent = send(session, "delegate:hold-budget", alice, (event) => observed.push(event), "budget");
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const steered = await post(session, "use another step", alice, "budget");
    expect(await steered.result()).toEqual({ type: "error", message: "The turn reached its model step limit while waiting for delegated work." });
    const output = await sent;
    expect(output.at(-1)?.type).toBe("turn.error");
    expect(output).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "interrupted" }));
    expect(budgetPrompts).toHaveLength(3);
  }, 15_000);

  test("a root copy cannot see files in the parent's sandbox", async () => {
    const output = await send("isolated", "root:isolated");
    expect(output).toContainEqual(expect.objectContaining({ type: "call.settled",
      outcome: "completed", output: expect.stringContaining("isolated") }));
    expect(output.find((event) => event.type === "tool.error")).toBeUndefined();
    const opened = output.find((event) => event.type === "child.opened")!;
    const { binding } = (await bindingFor("isolated", opened))!;
    const cache = path.join(root, ".teve");
    const marker = readdirSync(cache, { recursive: true, encoding: "utf8" })
      .find((item) => path.basename(item) === "delegated-sandbox-marker");
    expect(marker).toBeDefined();
    await clearSession(env.client, { agent: "main", session: "isolated" });
    const child = env.client.workflow.getHandle(binding.workflowId);
    await child.result();
    expect(existsSync(path.join(cache, marker!))).toBe(false);
  });

  test("settlement carries the child's identity and rejects unsupported interactions", async () => {
    const auth = await send("identity", "delegate:call who {}");
    const output = auth.find((event) => event.type === "call.settled");
    expect(JSON.stringify(output)).toContain('alice');
    expect(JSON.stringify(output)).toContain('teve:main:identity');
    const question = JSON.stringify({ question: "Which color?", options: [{ label: "red", description: "warm" }, { label: "blue", description: "cool" }] });
    const asked = await send("question", `delegate:call ask_question ${question}`);
    expect(asked).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "failed", error: expect.stringContaining("cannot ask a question") }));
    expect(asked.some((event) => event.type === "question.asked")).toBe(false);
    const signIn = await send("sign-in", 'delegate:call teve__tool {"name":"tracker__list_issues","input":{"team":"TEV"}}');
    expect(signIn).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "failed",
      error: expect.stringContaining("cannot request a sign-in") }));
    expect(signIn.some((event) => event.type === "signin.asked")).toBe(false);
    const inline = await send("inline-sign-in", "delegate:call inline_sign_in {}");
    expect(inline).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "failed",
      error: expect.stringContaining("cannot request a sign-in") }));
    expect(inline.some((event) => event.type === "signin.asked")).toBe(false);
    expect(resolutions).not.toHaveLength(0);
    for (const { child, sessionId } of resolutions) expect(child?.workflowId).toBe(sessionId);
    expect(Reflect.get(globalThis, Symbol.for("teve.test.child-sign-in"))).toBeUndefined();
  }, 20_000);

  test("child approval waits, accepts one authenticated answer, and delivers a denial to the child", async () => {
    const key = Symbol.for("teve.test.child-approved");
    const prior = Number(Reflect.get(globalThis, key) ?? 0);
    for (const optionId of ["approve", "deny"] as const) {
      const session = `forward-${optionId}`;
      const ref = { agent: "main", session };
      const initial = await send(session, "delegate:call gated {}", alice, undefined, "main", true);
      const opened = initial.find((event) => event.type === "interaction.opened")!;
      expect(opened).toMatchObject({ request: { kind: "approval", title: "reviewer" }, origin: { call: { name: "gated" } } });
      if (optionId === "approve") {
        const childOpened = initial.find((event) => event.type === "child.opened")!;
        const { binding } = (await bindingFor(session, childOpened))!;
        const child = env.client.workflow.getHandle(binding.workflowId);
        await child.signal(CHILD_RESPONSE, {
          admission: { binding, callId: childOpened.owner.callId, sequence: 1 },
          answer: { interactionId: opened.origin!.interactionId, optionId },
          auth: bob, responseId: "wrong-tenant",
        });
        await expect.poll(async () => (await parent(session).fetchHistory()).events?.flatMap((event) => {
          const signal = event.workflowExecutionSignaledEventAttributes;
          const payload = signal?.input?.payloads?.[0];
          return signal?.signalName === CHILD_INTERACTION && payload
            ? [defaultPayloadConverter.fromPayload<ChildInteractionNotice>(payload)] : [];
        })).toContainEqual(expect.objectContaining({ kind: "acknowledged", responseId: "wrong-tenant", accepted: false }));
        expect(await pendingInteractions(env.client, ref, alice)).toEqual([
          expect.objectContaining({ interactionId: opened.interactionId }),
        ]);
      }
      const answers = [{ interactionId: opened.interactionId, optionId, ...(optionId === "deny" && { text: "Use the draft." }) }];
      const offset = await sessionStreamOffset(env.client, ref);
      const input = { ...ref, answers, deliveryId: `decision-${optionId}` };
      await expect(respond(env.client, { ...input, auth: { ...alice, principalId: "another" } })).rejects.toThrow();
      await expect(respond(env.client, { ...input, auth: bob })).rejects.toThrow();
      const receipt = await respond(env.client, { ...input, auth: alice });
      expect(await respond(env.client, { ...input, auth: alice })).toEqual(receipt);
      const events = [];
      for await (const event of streamTurn(env.client, ref, offset, receipt.deliveryId)) events.push(event);
      expect(events).toContainEqual(expect.objectContaining({
        type: "interaction.settled", interactionId: opened.interactionId,
        outcome: optionId === "approve" ? "accepted" : "declined",
      }));
      expect(JSON.stringify(events)).toContain(optionId === "approve" ? "approved" : "Use the draft.");
      expect(Reflect.get(globalThis, key)).toBe(prior + 1);
    }
  }, 20_000);

  test("a live correction the child reads settles with outputOf", async () => {
    const session = "child-shared";
    const observed: SessionOutput[] = [];
    const initial = send(session, "delegate:hold-shared", alice, (event) => observed.push(event));
    await waitForChild("hold-shared");
    const correction = await post(session, "correct");
    await expect.poll(() => observed.some((event) =>
      event.type === "tool.result" && typeof event.output === "string" && event.output.startsWith("Sent to task ")),
    { timeout: 5_000 }).toBe(true);
    childReleases.get("hold-shared")!();
    const results = (await initial).filter((event) => event.type === "call.settled");
    expect(results).toMatchObject([
      { outcome: "completed", output: "You said: correction request" },
      { outcome: "completed", outputOf: { callId: results[0]?.callId } },
    ]);
    expect(await correction.result()).toMatchObject({ type: "reply" });
  }, 15_000);

  test("a live child correction withdraws its approval before the model reads the correction", async () => {
    const session = "withdraw-child-approval";
    const ref = { agent: "main", session };
    const initial = await send(session, "delegate:call gated {}", alice, undefined, "main", true);
    const opened = initial.find((event) => event.type === "child.opened")!;
    const approval = initial.find((event) => event.type === "interaction.opened")!;
    expect(approval).toMatchObject({ request: { kind: "approval" } });
    const { binding } = (await bindingFor(session, opened))!;
    const child = env.client.workflow.getHandle(binding.workflowId);
    const offset = await sessionStreamOffset(env.client, ref);
    await child.signal(CHILD_ADMIT, {
      binding, sequence: 2, callId: "correction", auth: alice, live: { interactions: true },
      message: "say Corrected request",
    });
    const events = [];
    for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: approval.interactionId, outcome: "withdrawn",
    }));
    const childStream = (await childEvents(binding)).events.map(([, event]) => event);
    expect(childStream).toContainEqual(expect.objectContaining({
      type: "tool.error", tool: "gated", message: "Tool approval was withdrawn by a newer message.",
    }));
    expect(childStream).toContainEqual(expect.objectContaining({ type: "turn.end", text: "Corrected request" }));
  }, 15_000);

  test.each([
    ["approval", "call gated {}", "tool.error", "Tool approval was withdrawn by a newer message."],
    ["question", 'call ask_question {"question":"Which report?"}', "tool.result", { interrupted: true }],
    ["sign-in", 'call teve__tool {"name":"tracker__list_issues","input":{"team":"TEV"}}', "signin.settled", "withdrawn"],
  ])("a parent follow-up withdraws a forwarded %s on both sides", async (kind, command, type, result) => {
    const session = `forward-withdraw-${kind}`;
    const ref = { agent: "main", session };
    const initial = await send(session, `delegate:${command}`, alice, undefined, "main", true);
    const opened = initial.find((event) => event.type === "child.opened")!;
    const interaction = initial.find((event) => event.type === "interaction.opened")!;
    expect(interaction).toMatchObject({ request: { kind } });
    const { binding } = (await bindingFor(session, opened))!;
    const offset = await sessionStreamOffset(env.client, ref);
    const update = await parent(session).startUpdate(MESSAGE_UPDATE, {
      args: [{ id: "follow-up", text: "say Use the latest report", auth: alice, interactionTransport: "direct" }],
      waitForStage: "ACCEPTED",
    });
    const events = [];
    for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
    expect(await update.result()).toMatchObject({ type: "reply" });
    expect(events).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: interaction.interactionId, outcome: "withdrawn",
    }));
    const childStream = (await childEvents(binding)).events.map(([, event]) => event);
    expect(childStream).toContainEqual(expect.objectContaining({
      type, ...(type === "tool.error" ? { message: result } : type === "tool.result" ? { output: result } : { outcome: result }),
    }));
    expect(await pendingInteractions(env.client, ref, alice)).toEqual([]);
  }, 15_000);

  test("a child hears that the parent has no room for another forwarded request", async () => {
    const session = "relay-capacity";
    const ref = { agent: "main", session };
    try {
      await send(session, "root:fill-relays", alice, undefined, "main", true);
      await expect.poll(async () => (await pendingInteractions(env.client, ref, alice)).length, { timeout: 5000 }).toBe(16);
      await waitForChild("hold-relay-overflow");
      childReleases.get("hold-relay-overflow")!();
      await expect.poll(async () => (await parent(session).query<EventsPage, [number]>(EVENTS_QUERY, 0)).events
        .map(([, event]) => event).filter((event) => event.type === "task.ended"), { timeout: 5000 })
        .toContainEqual(expect.objectContaining({
          outcome: "failed", error: "The parent session already has 16 open interactions.",
        }));
      expect(await pendingInteractions(env.client, ref, alice)).toHaveLength(16);
    } finally {
      await cancelTurn(env.client, { ...ref, auth: alice });
    }
  }, 15_000);

  test("a delegated approval and idle child expiry follow the workflow clock", async () => {
    const clock = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const timerWorker = await createTeveWorker({
        root, registry, connection: clock.nativeConnection, toolArtifacts: storage,
        provider: new MockProviderV4({ languageModels: { "task-root": rootModel, "task-child": specialistModel } }),
      });
      await timerWorker.runUntil(async () => {
        for (const expires of [false, true]) {
          const ref = { agent: "main", session: expires ? "forwarded-expiry" : "forwarded-paused" };
          const events = [];
          for await (const event of sendMessage(clock.client, {
            ...ref, text: "delegate:call gated {}", auth: alice, approvals: true,
          })) events.push(event);
          expect(events.some((event) => event.type === "interaction.opened")).toBe(true);
          const [row] = await pendingInteractions(clock.client, ref, alice);
          expect(row?.request.kind).toBe("approval");
          expect(row?.expiresAt).toBeDefined();
          const remaining = row!.expiresAt! - (await clock.currentTimeMs());
          expect(remaining).toBeLessThanOrEqual(APPROVAL_TIMEOUT_MS);
          expect(remaining).toBeGreaterThan(APPROVAL_TIMEOUT_MS - 5000);
          const offset = await sessionStreamOffset(clock.client, ref);
          await clock.sleep(TASK_CALL_MS + 1000);
          expect((await pendingInteractions(clock.client, ref, alice))[0]?.interactionId).toBe(row!.interactionId);
          if (expires) {
            await clock.sleep(row!.expiresAt! - (await clock.currentTimeMs()) + 1000);
          } else {
            await respond(clock.client, { ...ref, auth: alice, answers: [{ interactionId: row!.interactionId, optionId: "approve" }] });
          }
          const ended = [];
          for await (const event of streamTurn(clock.client, ref, offset)) ended.push(event);
          expect(ended).toContainEqual(expect.objectContaining({
            type: "interaction.settled", interactionId: row!.interactionId, outcome: expires ? "expired" : "accepted",
          }));
          expect(ended).toContainEqual(expect.objectContaining({
            type: "call.settled", taskId: expect.any(String), outcome: "completed",
            output: expect.stringContaining(expires ? "Tool approval expired before anyone responded." : "approved"),
          }));
          expect(await pendingInteractions(clock.client, ref, alice)).toEqual([]);
        }

        const ref = { agent: "main", session: "orphan-relay" };
        const parent = clock.client.workflow.getHandle(sessionWorkflowId(ref));
        const events = [];
        for await (const event of sendMessage(clock.client, {
          ...ref, text: "root:orphan-relay", auth: alice, approvals: true,
        })) events.push(event);
        const [row] = await pendingInteractions(clock.client, ref, alice);
        expect(row?.request.kind).toBe("approval");
        const opened = events.find((event) => event.type === "child.opened")!;
        const { binding } = await parent.query<{ binding: ChildBinding }, [{ callId: string; childId: string; owner: string }]>(TASK_BINDING_QUERY, {
          callId: opened.owner.callId, childId: opened.sessionId, owner: taskOwner(alice),
        });
        const cache = path.join(root, ".teve");
        const marker = readdirSync(cache, { recursive: true, encoding: "utf8" })
          .find((item) => path.basename(item) === "orphan-relay-marker");
        expect(marker).toBeDefined();
        await parent.terminate("Test an orphaned forwarded request");
        const child = clock.client.workflow.getHandle(binding.workflowId);
        await clock.sleep(row!.expiresAt! - (await clock.currentTimeMs()) + 1000);
        await child.result();
        expect(existsSync(path.join(cache, marker!))).toBe(false);

        const clockParent = (session: string) => clock.client.workflow.getHandle(sessionWorkflowId({ agent: "main", session }));
        const clockBindingFor = (session: string, childOpened: ChildOpened) =>
          clockParent(session).query<{ binding: ChildBinding; status: string } | undefined, [{ callId: string; childId: string; owner: string }]>(
            TASK_BINDING_QUERY,
            { callId: childOpened.owner.callId, childId: childOpened.sessionId, owner: taskOwner(alice) },
          );
        const clockSend = async (session: string, text: string) => {
          const seen: SessionOutput[] = [];
          for await (const event of sendMessage(clock.client, { agent: "main", session, auth: alice, text })) seen.push(event);
          return seen;
        };

        const shortEvents = await clockSend("expiry", "root:short");
        const shortOpened = shortEvents.find((event) => event.type === "child.opened")!;
        expect((await clockBindingFor("expiry", shortOpened))?.status).toBe("idle");
        await clock.sleep(5 * 60_000 + 1_000);
        await expect.poll(() => clockBindingFor("expiry", shortOpened), { timeout: 5_000 }).toBeUndefined();

        const expired = await clockSend("orphan", "root:short");
        const orphanOpened = expired.find((event) => event.type === "child.opened")!;
        const record = (await clockBindingFor("orphan", orphanOpened))!;
        expect(record.status).toBe("idle");
        await clockParent("orphan").terminate("test orphan recovery");
        const orphanChild = clock.client.workflow.getHandle(record.binding.workflowId);
        await clock.sleep(5 * 60_000 + 1_000);
        await orphanChild.result();
      });
    } finally {
      await clock.teardown();
    }
  }, 30_000);

  test.each(["cancellation", "clear"] as const)("a parent %s closes the child and rejects a stale answer", async (kind) => {
    const session = `forward-${kind}`;
    const ref = { agent: "main", session };
    const initial = await send(session, 'delegate:call ask_question {"question":"Which report?"}', alice, undefined, "main", true);
    const opened = initial.find((event) => event.type === "interaction.opened")!;
    expect(opened).toMatchObject({ request: { kind: "question" } });
    const childOpened = initial.find((event) => event.type === "child.opened")!;
    const { binding } = (await bindingFor(session, childOpened))!;
    const child = env.client.workflow.getHandle(binding.workflowId);
    const offset = await sessionStreamOffset(env.client, ref);
    if (kind === "clear") await clearSession(env.client, { ...ref, auth: alice });
    else await cancelTurn(env.client, { ...ref, auth: alice });
    const events = [];
    for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: "interaction.settled", interactionId: opened.interactionId, outcome: "interrupted" }));
    await child.result();
    expect(await pendingInteractions(env.client, ref, alice)).toEqual([]);
    await expect(respond(env.client, { ...ref, auth: alice, answers: [{ interactionId: opened.interactionId, text: "Late" }] })).rejects.toThrow();
  }, 15_000);

  test("cancelling a task closes its forwarded question and child", async () => {
    const session = "cancel-forwarded-task";
    const ref = { agent: "main", session };
    const initial = await send(session, "root:cancel-forwarded", alice, undefined, "main", true);
    const question = initial.find((event) => event.type === "interaction.opened")!;
    expect(question).toMatchObject({ request: { kind: "question" } });
    const opened = initial.find((event) => event.type === "child.opened")!;
    const { binding } = (await bindingFor(session, opened))!;
    const child = env.client.workflow.getHandle(binding.workflowId);
    const offset = await sessionStreamOffset(env.client, ref);
    await taskCancelReady.promise;
    try {
      expect(await getTurnState(env.client, ref)).toEqual({
        status: "running", turnId: "turn_0", caller: { id: "alice", type: "user" },
        waitingOn: ["question", "tasks"], workingTasks: [{ id: binding.taskId, tool: "reviewer" }],
      });
    } finally {
      releaseTaskCancel!();
    }
    const events = [];
    for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: question.interactionId, outcome: "interrupted",
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "task.ended", taskId: binding.taskId, outcome: "cancelled",
    }));
    await child.result();
  }, 15_000);

  test.each([
    ["connection", 'call teve__tool {"name":"tracker__list_issues","input":{"team":"TEV"}}'],
    ["inline", "call inline_sign_in {}"],
  ])("a delegated %s sign-in settles through the parent stream", async (name, command) => {
    const session = `forward-sign-in-${name}`;
    const ref = { agent: "main", session };
    const initial = await send(session, `delegate:${command}`, alice, undefined, "main", true);
    const opened = initial.find((event) => event.type === "interaction.opened")!;
    expect(opened).toMatchObject({ request: { kind: "sign-in", title: "reviewer", signIn: { name: expect.any(String) } } });
    expect(JSON.stringify(opened)).not.toContain("callbackUrl");
    const offset = await sessionStreamOffset(env.client, ref);
    const callback = new URL(String(Reflect.get(globalThis, Symbol.for("teve.test.child-sign-in"))));
    const handle = createConnectionCallbackRoutes({ client: env.client });
    if (name === "connection") {
      await respond(env.client, { ...ref, auth: alice, answers: [{ interactionId: opened.interactionId, optionId: "decline" }] });
      expect((await handle(new Request(callback)))?.status).toBe(404);
    } else {
      callback.searchParams.set("code", "good");
      expect((await handle(new Request(callback)))?.status).toBe(200);
    }
    const events = [];
    for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: opened.interactionId, outcome: name === "inline" ? "accepted" : "declined",
    }));
    if (name === "inline") expect(JSON.stringify(events)).toContain("connected");
  }, 15_000);

  test("a delegated tool can return JSON shaped like an inline auth envelope", async () => {
    const output = await send("child-envelope", 'delegate:call who {"wrapper":true}');
    expect(output).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed",
      output: expect.stringContaining(JSON.stringify({ inlineAuthResult: "v2", error: "A field in the data", output: { value: 20 } })),
    }));
  });

  test("media is available only in the child's execution chain and expires when it closes", async () => {
    const session = "child-media";
    const output = await send(session, "delegate:call snapshot {}");
    const opened = output.find((event) => event.type === "child.opened")!;
    const { binding } = (await bindingFor(session, opened))!;
    const child = env.client.workflow.getHandle(binding.workflowId);
    const described = await child.describe();
    const scoped = {
      namespace: env.client.workflow.options.namespace,
      workflowId: binding.workflowId,
      firstRunId: described.raw.workflowExecutionInfo!.firstRunId!,
    };
    const parentRun = await parent(session).describe();
    const toolResult = (await childEvents(binding)).events.find(([, event]) => event.type === "tool.result");
    expect(toolResult?.[1]).toMatchObject({ output: { type: "tool-artifact-result", attachments: [{ kind: "media" }] } });
    const { handle } = (toolResult![1] as { output: { attachments: { handle: string }[] } }).output.attachments[0]!;
    expect(await resolveToolArtifact(storage, scoped, handle)).toBeDefined();
    expect(await resolveToolArtifact(storage, {
      ...scoped, workflowId: parent(session).workflowId, firstRunId: parentRun.raw.workflowExecutionInfo!.firstRunId!,
    }, handle)).toBeUndefined();
    await endSession(env.client, { agent: "main", session });
    await env.client.connection.withDeadline(Date.now() + 10_000, () => child.result());
    await expect.poll(() => resolveToolArtifact(storage, scoped, handle), { timeout: 5_000 }).toBeUndefined();
  }, 20_000);

  test("a delegated session closes and deletes its sandbox while artifact lease cleanup retries", async () => {
    const ref = { agent: "main", session: "child-media-store-down" };
    const output = await send(ref.session, "root:sandbox-media");
    const opened = output.find((event) => event.type === "child.opened")!;
    const { binding } = (await bindingFor(ref.session, opened))!;
    const child = env.client.workflow.getHandle(binding.workflowId);
    const { raw } = await child.describe();
    const scope = artifactScope(storage.project, env.client.workflow.options.namespace, child.workflowId,
      raw.workflowExecutionInfo!.firstRunId!);
    const cache = path.join(root, ".teve");
    const marker = readdirSync(cache, { recursive: true, encoding: "utf8" })
      .find((item) => path.basename(item) === "delegated-media-marker");
    expect(marker).toBeDefined();

    const storeReceivedClose = Promise.withResolvers<void>();
    const failStoreCalls = Promise.withResolvers<void>();
    const lease = storage.store.lease;
    const failingLease = vi.spyOn(storage.store, "lease").mockImplementation(async (...args) => {
      if (args[0] !== scope) return await lease(...args);
      if (args[2] === "close") storeReceivedClose.resolve();
      await failStoreCalls.promise;
      throw new Error("Artifact store unavailable.");
    });
    try {
      await endSession(env.client, ref);
      await storeReceivedClose.promise;
      await env.client.connection.withDeadline(Date.now() + 5_000, () => child.result());
      expect(existsSync(path.join(cache, marker!))).toBe(false);
      failStoreCalls.resolve();
      const cleanupId = (await child.fetchHistory()).events
        ?.find((event) => event.childWorkflowExecutionStartedEventAttributes)
        ?.childWorkflowExecutionStartedEventAttributes?.workflowExecution?.workflowId;
      expect(cleanupId).toBeDefined();
      const cleanup = env.client.workflow.getHandle(cleanupId!);
      await expect(env.client.connection.withDeadline(Date.now() + 15_000, () => cleanup.result()))
        .rejects.toMatchObject({ cause: { cause: { message: "Artifact store unavailable." } } });
      expect(failingLease.mock.calls.filter(([target, , operation]) => target === scope && operation === "close")).toHaveLength(3);
    } finally {
      failStoreCalls.resolve();
      failingLease.mockRestore();
    }
  }, 30_000);

  test("an endsTurn tool refuses to run while a task works, and the turn waits for the task", async () => {
    const observed: SessionOutput[] = [];
    const sent = send("ask-working", "root:ask-working", alice, (event) => observed.push(event));
    await waitForChild("hold-ask-working");
    await expect.poll(() => observed.some((event) => event.type === "tool.error" && event.tool === "ask"), { timeout: 10_000 }).toBe(true);
    childReleases.get("hold-ask-working")!();
    const output = await sent;
    expect(output.find((event) => event.type === "tool.error" && event.tool === "ask"))
      .toMatchObject({ message: "Wait for working tasks before ending the turn." });
    expect(output.some((event) => event.type === "tool.result" && event.tool === "ask")).toBe(false);
    expect(output.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("<task_result") });
  }, 20_000);

  test("the model can stop a working task", async () => {
    const observed: SessionOutput[] = [];
    const sent = send("stop-tool", "delegate:hold-stop-tool", alice, (event) => observed.push(event));
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const cancel = await post("stop-tool", "cancel task");
    expect(await cancel.result()).toEqual({ type: "reply", text: "Stopped the child." });
    expect(await sent).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "interrupted" }));
  }, 20_000);

  test("each admitted call gets a full deadline even when its child has not reported", async () => {
    const session = "deadline";
    const observed: SessionOutput[] = [];
    const bothCallsStarted = Promise.withResolvers<void>();
    let callsStarted = 0;
    const sent = send(session, "delegate:hold-deadline", alice, (event) => {
      observed.push(event);
      if (event.type === "call.started" && ++callsStarted === 2) bothCallsStarted.resolve();
    });
    await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
    const correction = await post(session, "correct");
    await Promise.race([
      bothCallsStarted.promise,
      sent.then(() => { throw new Error("The parent stopped before recording both calls."); }),
    ]);
    const { events } = await parent(session).fetchHistory();
    const deadlines = events?.flatMap((event) => {
      const duration = event.timerStartedEventAttributes?.startToFireTimeout;
      return Number(duration?.seconds) > 890 && Number(duration?.seconds) < 910
        ? [[Number(duration?.seconds), duration?.nanos ?? 0]] : [];
    });
    expect(deadlines).toEqual([[900, 0], [900, 0]]);
    expect(observed.some((event) => event.type === "call.settled")).toBe(false);
    await cancelTurn(env.client, { agent: "main", session });
    await correction.result();
    expect((await sent).at(-1)?.type).toBe("turn.cancelled");
  }, 20_000);

  test("a deadline settles a call when its child never reports", async () => {
    const taskQueue = "managed-task-deadline";
    const fixture = fileURLToPath(new URL("./fixtures/task-deadline.ts", import.meta.url));
    const closeChild = vi.fn(async () => undefined);
    const deadlineWorker = await Worker.create({
      taskQueue, connection: env.nativeConnection, workflowsPath: fixture,
      interceptors: { workflowModules: [fixture] },
      activities: { admitChild: async () => undefined, closeChild },
    });
    const result = await deadlineWorker.runUntil(() => env.client.workflow.execute<typeof delegatedCallWithoutReply>(
      "delegatedCallWithoutReply", { workflowId: "managed-task-deadline", taskQueue },
    ));
    expect(result.timerRequests).toEqual([900_000]);
    expect(result.working).toBe(false);
    expect(result.events.filter((event) => event.type === "call.settled")).toEqual([
      expect.objectContaining({ callId: "unanswered", outcome: "failed", error: "The delegated turn timed out." }),
    ]);
    expect(result.results[0]?.content).toContain("The delegated turn timed out.");
    expect(closeChild).toHaveBeenCalledOnce();
  }, 15_000);

  test("cancelling during admission closes a child that starts after the cancel", async () => {
    const session = "cancel-admission";
    const sent = send(session, "delegate:hold-admission-cancel");
    await expect.poll(() => admissionGate, { timeout: 5_000 }).toBeDefined();
    const { binding, release } = admissionGate!;
    try {
      await cancelTurn(env.client, { agent: "main", session });
    } finally {
      release();
    }
    const output = await sent;
    expect(output.filter((event) => event.type === "call.settled")).toEqual([
      expect.objectContaining({ outcome: "interrupted", taskId: binding.taskId }),
    ]);
    expect(output.some((event) => event.type === "child.opened")).toBe(false);
    const child = env.client.workflow.getHandle(binding.workflowId);
    await child.result();
  }, 20_000);

  test("cancelling a turn or clearing a conversation closes its child", async () => {
    for (const session of ["cancel", "clear", "end"] as const) {
      const observed: SessionOutput[] = [];
      const sent = send(session, `delegate:hold-${session}`, alice, (event) => observed.push(event));
      await expect.poll(() => sawHold(observed), { timeout: 10_000 }).toBe(true);
      const opened = observed.find((event) => event.type === "child.opened")!;
      const linked = await bindingFor(session, opened);
      expect(linked?.status).toBe("working");
      expect(await bindingFor(session, opened, bob)).toBeUndefined();
      const ref = { agent: "main", session };
      if (session === "end") {
        const closed = sent.catch(() => []);
        await endSession(env.client, ref);
        await closed;
      } else {
        if (session === "clear") await clearSession(env.client, ref);
        else await cancelTurn(env.client, ref);
        expect(await sent).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "interrupted" }));
        expect(await bindingFor(session, opened)).toBeUndefined();
      }
      await env.client.workflow.getHandle(linked!.binding.workflowId).result();
    }
  }, 25_000);
});
