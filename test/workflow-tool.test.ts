import type { AddressInfo } from "node:net";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import { type Client, WithStartWorkflowOperation } from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createChannelHandler } from "../src/channels/host.js";
import { serveChannels } from "../src/channels/server.js";
import {
  answerQuestion,
  cancelTurn,
  getMessages,
  pendingInteractions,
  respond,
  sendMessage,
  sessionStreamOffset,
  sessionWorkflowId,
  streamTurn,
  type SessionOutput,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  DEFAULT_TASK_QUEUE,
  MESSAGE_UPDATE,
  OPEN_QUESTION_QUERY,
  SESSION_WORKFLOW,
  type AskedQuestion,
  type MessageInput,
  type TurnOutcome,
} from "../src/types.js";
import { Client as EveClient } from "../src/vendor/eve/client/index.js";
import type { SessionStreamEvent } from "../src/vendor/eve/protocol/session-event.js";
import { createStreamChecker } from "../src/vendor/eve/protocol/session-events/checker.js";
import type { StoredLine } from "../src/vendor/eve/protocol/session-events/envelope.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { createActivities } from "../src/activities.js";
import { MockActivityEnvironment } from "@temporalio/testing";
import { assertWorkflowToolBudget, normalizeJournalJson, validateToolQuestion } from "../src/workflow-tool.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const COUNTERS = Symbol.for("teve.test.workflow-tool-counters");
const auth = { authenticator: "test", principalType: "user", principalId: "alice", attributes: {} };

interface Counters {
  preview: number;
  apply: number;
  plan: number;
  dynamicPreview: number;
}

const counters = (): Counters => (globalThis as Record<symbol, Counters>)[COUNTERS]!;

describe("workflow tool validation helpers", () => {
  test("validateToolQuestion validates confirmation, select, and text questions and rejects malformed definitions", () => {
    expect(
      validateToolQuestion({
        prompt: "Apply these changes?",
        title: "Confirm change",
        display: "confirmation",
        allowFreeform: false,
        options: [
          { id: "apply", label: "Apply", style: "primary", description: "Commit now" },
          { id: "cancel", label: "Cancel", style: "danger" },
        ],
      })
    ).toEqual({
      prompt: "Apply these changes?",
      title: "Confirm change",
      display: "confirmation",
      allowFreeform: false,
      options: [
        { id: "apply", label: "Apply", style: "primary", description: "Commit now" },
        { id: "cancel", label: "Cancel", style: "danger" },
      ],
    });

    expect(() => validateToolQuestion({ prompt: "   " })).toThrow("prompt");
    expect(() => validateToolQuestion({ prompt: "Pick", display: "grid" as never })).toThrow("display");
    expect(() => validateToolQuestion({ prompt: "Pick", options: [] })).toThrow("non-empty array");
    expect(() =>
      validateToolQuestion({
        prompt: "Pick",
        options: [
          { id: "dup", label: "One" },
          { id: "dup", label: "Two" },
        ],
      })
    ).toThrow("duplicate option id");
    expect(() =>
      validateToolQuestion({
        prompt: "Pick",
        display: "select",
        options: [{ id: "a", label: "A" }],
        initialOptionId: "missing",
      })
    ).toThrow("does not match any option");
    expect(() =>
      validateToolQuestion({
        prompt: "Pick",
        options: [{ id: "a", label: "A", style: "warning" as never }],
      })
    ).toThrow("style");
  });

  test("normalizeJournalJson and assertWorkflowToolBudget enforce JSON serializability and size caps", () => {
    expect(normalizeJournalJson(undefined, "step")).toBeNull();
    expect(normalizeJournalJson({ ok: true }, "step")).toEqual({ ok: true });
    expect(() => normalizeJournalJson(() => {}, "step")).toThrow("JSON-serializable");
    expect(() =>
      assertWorkflowToolBudget(
        Array.from({ length: 65 }, (_, index) => ({ kind: "step", name: `s${index}`, output: index }))
      )
    ).toThrow("limit of 64");
    expect(() =>
      assertWorkflowToolBudget([{ kind: "step", name: "huge", output: "x".repeat(70 * 1024) }])
    ).toThrow("state limit");
    expect(() =>
      assertWorkflowToolBudget([{ kind: "step", name: "ok", output: "x" }], 1025 * 1024)
    ).toThrow("cumulative history limit");
  });
});

describe("authored defineWorkflowTool with ctx.ask()", () => {
  const mock = createMockProvider();
  let root: string;
  let environment: TestWorkflowEnvironment;
  let client: Client;
  let worker: Worker;
  let registry: AgentRegistry;
  let running: Promise<void>;
  let server: Server;
  let baseUrl: string;
  let eve: EveClient;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    process.env.TEVE_DEV = "1";
    root = copyFixture();
    const waiterDir = path.join(root, "agents", "waiter");
    const toolsDir = path.join(waiterDir, "tools");
    const childDir = path.join(waiterDir, "subagents", "specialist");
    mkdirSync(path.join(childDir, "tools"), { recursive: true });

    writeFileSync(
      path.join(toolsDir, "update_price.ts"),
      `import { defineWorkflowTool } from "@nautilusengineering/teve";

export default defineWorkflowTool({
  description: "Preview a price update, ask for confirmation, and apply it.",
  inputSchema: {
    type: "object",
    properties: { sku: { type: "string" }, price: { type: "number" } },
    required: ["sku", "price"],
  },
  async execute(input, ctx) {
    const c = globalThis[Symbol.for("teve.test.workflow-tool-counters")];
    const preview = await ctx.step("preview", () => {
      c.preview += 1;
      return { sku: input.sku, price: input.price, previewId: "prev-" + c.preview };
    });
    const answer = await ctx.ask({
      title: "Confirm price update",
      prompt: "Set " + preview.sku + " to $" + preview.price + "?",
      display: "confirmation",
      allowFreeform: false,
      options: [
        { id: "apply", label: "Apply", style: "primary" },
        { id: "cancel", label: "Cancel", style: "danger" },
      ],
    });
    if (answer.status === "unavailable") {
      return { applied: false, status: "unavailable", previewId: preview.previewId };
    }
    if (answer.status !== "answered" || answer.optionId !== "apply") {
      return { applied: false, status: answer.status, optionId: answer.status === "answered" ? answer.optionId : undefined };
    }
    const applied = await ctx.step("apply", () => {
      c.apply += 1;
      return { sku: preview.sku, price: preview.price, previewId: preview.previewId, applyCount: c.apply };
    });
    return { applied: true, ...applied };
  },
});`
    );

    writeFileSync(
      path.join(toolsDir, "safe_try_ask.ts"),
      `import { defineWorkflowTool } from "@nautilusengineering/teve/tools";

export default defineWorkflowTool({
  description: "Wrap ctx.ask inside a user try/catch block.",
  inputSchema: { type: "object" },
  async execute(_input, ctx) {
    try {
      const answer = await ctx.ask({ prompt: "Continue inside try?" });
      return { caught: false, answer };
    } catch (error) {
      return { caught: true, error: String(error) };
    }
  },
});`
    );

    writeFileSync(
      path.join(toolsDir, "wizard.ts"),
      `import { defineWorkflowTool } from "@nautilusengineering/teve";

export default defineWorkflowTool({
  description: "Two-step wizard with two sequential ctx.ask calls.",
  inputSchema: { type: "object" },
  async execute(_input, ctx) {
    const c = globalThis[Symbol.for("teve.test.workflow-tool-counters")];
    const region = await ctx.ask({
      title: "Choose region",
      prompt: "Select a deployment region.",
      display: "select",
      initialOptionId: "us-east",
      options: [
        { id: "us-east", label: "US East" },
        { id: "eu-west", label: "EU West" },
      ],
    });
    if (region.status !== "answered") return { aborted: "region", status: region.status };
    const plan = await ctx.step("plan", () => {
      c.plan += 1;
      return { region: region.optionId ?? region.text, planId: "plan-" + c.plan };
    });
    const confirm = await ctx.ask({
      title: "Deploy plan",
      prompt: "Deploy " + plan.planId + " to " + plan.region + "?",
      display: "confirmation",
      options: [
        { id: "deploy", label: "Deploy", style: "primary" },
        { id: "abort", label: "Abort", style: "danger" },
      ],
    });
    return {
      plan,
      confirmed: confirm.status === "answered" && confirm.optionId === "deploy",
    };
  },
});`
    );

    writeFileSync(
      path.join(toolsDir, "gated_projected.ts"),
      `import { defineWorkflowTool, toolOutput } from "@nautilusengineering/teve/tools";

export default defineWorkflowTool({
  description: "Combines approval, ctx.ask, ctx.sleep, and toModelOutput.",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  approval: { request: () => true, prompt: ({ input }) => "Allow workflow for " + input.name + "?" },
  async execute(input, ctx) {
    const slept = await ctx.sleep("50 milliseconds");
    const answer = await ctx.ask({ prompt: "Add a note for " + input.name + "?" });
    return {
      name: input.name,
      waited: slept.waitedSeconds,
      note: answer.status === "answered" ? (answer.text ?? answer.optionId) : "none",
      approvedBy: ctx.approval?.responder.principalId,
    };
  },
  toModelOutput(output) {
    const data = output as { name: string; note: string; approvedBy?: string };
    return toolOutput.text("Completed " + data.name + " (" + data.note + ") by " + data.approvedBy);
  },
});`
    );

    writeFileSync(
      path.join(toolsDir, "dynamic_workflow.ts"),
      `import { defineDynamic, defineWorkflowTool } from "@nautilusengineering/teve";

export default defineDynamic((ctx) => defineWorkflowTool({
  description: "Dynamic workflow tool for " + ctx.session.name,
  inputSchema: { type: "object" },
  async execute(_input, toolCtx) {
    const c = globalThis[Symbol.for("teve.test.workflow-tool-counters")];
    const snap = await toolCtx.step("snap", () => {
      c.dynamicPreview += 1;
      return { session: ctx.session.name, count: c.dynamicPreview };
    });
    const answer = await toolCtx.ask({ prompt: "Approve dynamic for " + snap.session + "?" });
    return { snap, answer };
  },
}));`
    );

    writeFileSync(
      path.join(toolsDir, "at_cap_ask.ts"),
      `import { defineWorkflowTool } from "@nautilusengineering/teve";

export default defineWorkflowTool({
  description: "Hits the 64-entry cap before calling ctx.ask().",
  inputSchema: { type: "object" },
  async execute(_input, ctx) {
    for (let i = 0; i < 64; i++) await ctx.step("s" + i, () => i);
    return await ctx.ask({ prompt: "Should never be shown." });
  },
});`
    );

    writeFileSync(path.join(childDir, "instructions.md"), "Specialist subagent.");
    writeFileSync(path.join(childDir, "agent.ts"), 'export default { model: "mock", description: "Specialist with workflow tool" };');
    writeFileSync(
      path.join(childDir, "tools", "child_confirm.ts"),
      `import { defineWorkflowTool } from "@nautilusengineering/teve";

export default defineWorkflowTool({
  description: "Child confirmation tool.",
  inputSchema: { type: "object" },
  async execute(_input, ctx) {
    const answer = await ctx.ask({
      prompt: "Child asks to proceed?",
      display: "confirmation",
      options: [
        { id: "yes", label: "Yes", style: "primary" },
        { id: "no", label: "No", style: "danger" },
      ],
    });
    return { childProceeded: answer.status === "answered" && answer.optionId === "yes" };
  },
});`
    );

    writeFileSync(path.join(toolsDir, "deferred_read.ts"), `
      export default {
        deferred: true,
        description: "Read a version.",
        retries: 2,
        inputSchema: { type: "object", properties: { version: { type: "string" } }, required: ["version"] },
        execute(input) { return input.version; },
      };
    `);
    writeFileSync(path.join(toolsDir, "deferred_release.ts"), `
      import { defineWorkflowTool, toolOutput } from "@nautilusengineering/teve/tools";
      export default defineWorkflowTool({
        deferred: true,
        description: "Review a deferred release.",
        label: {
          start: ({ version }) => "Apply " + version,
          complete: ({ version }, output) => "Applied " + version + " by " + output.by,
        },
        inputSchema: { type: "object", properties: { version: { type: "string" } }, required: ["version"] },
        approval: {
          request: ({ toolName, toolInput }) => toolName === "deferred_release" && toolInput.version !== "denied" ? "user-approval" : "denied",
          prompt: ({ input }) => "Review " + input.version + "?",
        },
        async execute(input, ctx) {
          const counts = globalThis[Symbol.for("teve.test.workflow-tool-counters")];
          const snap = await ctx.step("preview", () => ({ version: input.version, count: ++counts.preview }));
          const answer = await ctx.ask({ prompt: "Confirm " + snap.version + "?" });
          if (answer.text !== "yes") return { applied: false };
          return ctx.step("apply", () => ({ applied: ++counts.apply, by: ctx.approval.responder.principalId }));
        },
        toModelOutput(output) { return toolOutput.text("Done by " + output.by); },
      });
    `);
    const catalog = path.join(root, "agents", "catalog");
    mkdirSync(path.join(catalog, "tools"), { recursive: true });
    writeFileSync(path.join(catalog, "instructions.md"), "Review actions before applying.");
    writeFileSync(path.join(catalog, "agent.ts"), `
      export default {
        model: "mock",
        dynamicDefinitions: "turn",
        prepareStep({ session }) {
          if (session.name === "filtered") return { activeTools: ["teve__search"] };
          if (session.name === "text-only") return { toolChoice: "none" };
          if (session.name === "forced-search") return { toolChoice: { type: "tool", toolName: "teve__search" } };
        },
        approval: ({ toolName, toolInput }) =>
          toolName === "submit" && toolInput.key === "ready" ? "user-approval" : "denied",
      };
    `);
    writeFileSync(path.join(catalog, "tools", "submit.ts"), `
      import { defineDynamic, defineWorkflowTool } from "@nautilusengineering/teve";
      export default defineDynamic(ctx => defineWorkflowTool({
        description: "Send a draft.",
        deferred: true,
        inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
        async execute(input, toolCtx) {
          return await toolCtx.step("save", () => ({ key: input.key, session: ctx.session.name }));
        },
      }));
    `);
    registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const cli = temporalCliPath();
    environment = await TestWorkflowEnvironment.createLocal(
      cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
    );
    client = environment.client;
    worker = await createTeveWorker({
      root,
      registry,
      connection: environment.nativeConnection,
      provider: mock.provider,
    });
    running = worker.run();

    const handler = createChannelHandler({ registry, client, devAgent: "waiter" });
    server = await serveChannels(handler, 0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    eve = new EveClient({ baseUrl });
  });

  beforeEach(() => {
    Object.assign(globalThis, {
      [COUNTERS]: { preview: 0, apply: 0, plan: 0, dynamicPreview: 0 },
    });
  });

  afterAll(async () => {
    delete process.env.TEVE_DEV;
    if (server !== undefined) await new Promise<void>((resolve) => server.close(() => resolve()));
    worker?.shutdown();
    if (running !== undefined) await running;
    if (environment !== undefined) await environment.teardown();
    rmSync(root, { recursive: true, force: true });
    Reflect.deleteProperty(globalThis, COUNTERS);
  });

  const collect = async (stream: AsyncIterable<SessionOutput>) => {
    const out: SessionOutput[] = [];
    for await (const event of stream) out.push(event);
    return out;
  };

  test("preview ctx.step runs once, pauses on ctx.ask(), settles immediately on answer, and applies mutation", async () => {
    const ref = { agent: "waiter", session: "preview-confirm" };
    const first = await collect(
      sendMessage(client, { ...ref, text: 'call update_price {"sku":"WIDGET","price":42}' })
    );
    const asked = first.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked");
    expect(asked).toBeDefined();
    expect(asked!.interactionId).toBe(`${asked!.callId}:ask:0`);
    expect(asked!.question).toMatchObject({
      title: "Confirm price update",
      prompt: "Set WIDGET to $42?",
      display: "confirmation",
      allowFreeform: false,
    });
    expect(counters().preview).toBe(1);
    expect(counters().apply).toBe(0);

    const handle = client.workflow.getHandle(sessionWorkflowId(ref));
    expect(await handle.query(OPEN_QUESTION_QUERY)).toBe(asked!.interactionId);

    const resumed = await collect(
      answerQuestion(client, { ...ref, callId: asked!.interactionId!, answer: "apply" })
    );
    const settledIndex = resumed.findIndex(
      (event) => event.type === "interaction.settled" && event.interactionId === asked!.interactionId
    );
    const resultIndex = resumed.findIndex(
      (event) => event.type === "tool.result" && event.tool === "update_price"
    );
    expect(settledIndex).toBeGreaterThanOrEqual(0);
    expect(resultIndex).toBeGreaterThan(settledIndex);
    expect(resumed[settledIndex]).toMatchObject({
      type: "interaction.settled",
      interactionId: asked!.interactionId,
      outcome: "accepted",
      response: { optionId: "apply" },
    });
    expect(resumed[resultIndex]).toMatchObject({
      type: "tool.result",
      tool: "update_price",
      output: { applied: true, sku: "WIDGET", price: 42, previewId: "prev-1", applyCount: 1 },
    });
    expect(resumed.at(-1)?.type).toBe("turn.end");
    expect(counters().preview).toBe(1);
    expect(counters().apply).toBe(1);
    expect(await handle.query(OPEN_QUESTION_QUERY)).toBeNull();
  });

  test("cancel option and unrelated follow-up message abort without applying mutation", async () => {
    const cancelRef = { agent: "waiter", session: "cancel-option" };
    const first = await collect(
      sendMessage(client, { ...cancelRef, text: 'call update_price {"sku":"BOLT","price":10}' })
    );
    const asked = first.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    const declined = await collect(
      answerQuestion(client, { ...cancelRef, callId: asked.interactionId!, answer: "cancel" })
    );
    expect(declined).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "update_price",
        output: { applied: false, status: "answered", optionId: "cancel" },
      })
    );
    expect(counters().preview).toBe(1);
    expect(counters().apply).toBe(0);

    const withdrawRef = { agent: "waiter", session: "withdraw-followup" };
    const second = await collect(
      sendMessage(client, { ...withdrawRef, text: 'call update_price {"sku":"NUT","price":5}' })
    );
    const asked2 = second.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    const offset = await sessionStreamOffset(client, withdrawRef);
    const followUp = await collect(
      sendMessage(client, { ...withdrawRef, text: "say never mind, do something else" })
    );
    const tail = await collect(streamTurn(client, withdrawRef, offset));
    const combined = [...followUp, ...tail];
    expect(combined).toContainEqual(
      expect.objectContaining({
        type: "interaction.settled",
        interactionId: asked2.interactionId,
        outcome: "withdrawn",
        reason: "superseded-by-message",
      })
    );
    expect(combined).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "update_price",
        output: { applied: false, status: "cancelled" },
      })
    );
    expect(counters().apply).toBe(0);
  });

  test("user try/catch around ctx.ask() does not swallow durable suspension", async () => {
    const ref = { agent: "waiter", session: "try-catch-ask" };
    const paused = await collect(sendMessage(client, { ...ref, text: "call safe_try_ask {}" }));
    const asked = paused.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked");
    expect(asked).toBeDefined();

    const resumed = await collect(
      answerQuestion(client, { ...ref, callId: asked!.callId, answer: "yes please" })
    );
    expect(resumed).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "safe_try_ask",
        output: { caught: false, answer: { status: "answered", text: "yes please" } },
      })
    );
    expect(resumed.at(-1)?.type).toBe("turn.end");
  });

  test("multi-step wizard handles two sequential ctx.ask() calls with distinct interaction IDs", async () => {
    const ref = { agent: "waiter", session: "wizard-two-asks" };
    const step1 = await collect(sendMessage(client, { ...ref, text: "call wizard {}" }));
    const q1 = step1.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    expect(q1.interactionId).toBe(`${q1.callId}:ask:0`);
    expect(q1.question.display).toBe("select");
    expect(q1.question.initialOptionId).toBe("us-east");

    const step2 = await collect(answerQuestion(client, { ...ref, callId: q1.interactionId!, answer: "eu-west" }));
    expect(step2).toContainEqual(
      expect.objectContaining({
        type: "interaction.settled",
        interactionId: q1.interactionId,
        outcome: "accepted",
        response: { optionId: "eu-west" },
      })
    );
    const q2 = step2.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    expect(q2.interactionId).toBe(`${q1.callId}:ask:1`);
    expect(q2.question.prompt).toBe("Deploy plan-1 to eu-west?");
    expect(counters().plan).toBe(1);

    const step3 = await collect(answerQuestion(client, { ...ref, callId: q2.interactionId!, answer: "deploy" }));
    expect(step3).toContainEqual(
      expect.objectContaining({
        type: "interaction.settled",
        interactionId: q2.interactionId,
        outcome: "accepted",
        response: { optionId: "deploy" },
      })
    );
    expect(step3).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "wizard",
        output: { plan: { region: "eu-west", planId: "plan-1" }, confirmed: true },
      })
    );
    expect(step3.at(-1)?.type).toBe("turn.end");
    expect(counters().plan).toBe(1);
  });

  test("scheduled unattended runs resolve ctx.ask() immediately as unavailable", async () => {
    const workflowId = sessionWorkflowId({ agent: "waiter", session: "scheduled-unattended" });
    const outcome = await client.workflow.executeUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [
        {
          id: "sched-1",
          text: 'call update_price {"sku":"NIGHT","price":99}',
          schedule: { definition: "nightly" },
        },
      ],
      startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
        workflowId,
        taskQueue: DEFAULT_TASK_QUEUE,
        args: [{ agent: "waiter" }],
        workflowIdConflictPolicy: "USE_EXISTING",
      }),
    });
    expect(outcome).toMatchObject({
      type: "reply",
      text: expect.stringContaining('"status":"unavailable"'),
    });
    expect(counters().preview).toBe(1);
    expect(counters().apply).toBe(0);
  });

  test("eveChannel streams valid interaction.opened, responds to ctx.ask(), and settles before call.settled", async () => {
    const { session, delivery } = await eve.sessions.create({ message: 'call update_price {"sku":"HTTP","price":15}' });
    const firstEvents: SessionStreamEvent[] = [];
    for await (const event of delivery.stream()) firstEvents.push(event);
    const opened = firstEvents.find((event) => event.type === "interaction.opened");
    expect(opened).toBeDefined();
    expect(opened?.type === "interaction.opened" && opened.data.request).toMatchObject({
      kind: "question",
      display: "confirmation",
      title: "Confirm price update",
      prompt: "Set HTTP to $15?",
    });
    const openedId = opened?.type === "interaction.opened" ? opened.data.interactionId : "";
    const openedCallId = opened?.type === "interaction.opened" && "callId" in opened.data.subject
      ? opened.data.subject.callId : "";
    expect(openedId).toBe(`${openedCallId}:ask:0`);

    const replyDelivery = await session.respond([{ interactionId: openedId, optionId: "apply" }]);
    const resumeEvents: SessionStreamEvent[] = [];
    for await (const event of replyDelivery.stream()) resumeEvents.push(event);

    const settledIdx = resumeEvents.findIndex(
      (event) => event.type === "interaction.settled" && event.data.interactionId === openedId
    );
    const callSettledIdx = resumeEvents.findIndex(
      (event) => event.type === "call.settled" && event.data.callId === openedCallId
    );
    expect(settledIdx).toBeGreaterThanOrEqual(0);
    expect(callSettledIdx).toBeGreaterThan(settledIdx);
    expect(resumeEvents[settledIdx]?.type === "interaction.settled" && resumeEvents[settledIdx]?.data).toMatchObject({
      interactionId: openedId,
      outcome: "accepted",
      response: { optionId: "apply" },
    });
    expect(resumeEvents[callSettledIdx]?.type === "call.settled" && resumeEvents[callSettledIdx]?.data).toMatchObject({
      callId: openedCallId,
      outcome: "completed",
      output: { applied: true, sku: "HTTP", price: 15, previewId: "prev-1", applyCount: 1 },
    });

    const response = await fetch(`${baseUrl}/eve/v1/session/${session.id}/stream?follow=false&startIndex=0`);
    const text = await response.text();
    const checker = createStreamChecker();
    let position = 0;
    const violations: unknown[] = [];
    for (const raw of text.trim().split("\n").filter(Boolean)) {
      const parsed = JSON.parse(raw) as StoredLine | { $eve: string };
      if ("$eve" in parsed) continue;
      violations.push(...checker.check(parsed, position++));
    }
    expect(violations).toEqual([]);
  });

  test("approval, ctx.sleep, ctx.ask, toModelOutput, dynamic defineWorkflowTool, and subagent forwarding compose cleanly", async () => {
    const gatedRef = { agent: "waiter", session: "gated-workflow" };
    const paused = await collect(
      sendMessage(client, { ...gatedRef, auth, approvals: true, text: 'call gated_projected {"name":"release-1"}' })
    );
    expect(paused.at(-1)?.type).toBe("turn.paused");
    const [approvalRow] = await pendingInteractions(client, gatedRef, auth);
    expect(approvalRow?.request.prompt).toBe("Allow workflow for release-1?");

    const afterApprovalOffset = await sessionStreamOffset(client, gatedRef);
    await respond(client, {
      ...gatedRef,
      auth,
      answers: [{ interactionId: approvalRow!.interactionId, optionId: "approve" }],
    });
    const toAsk = await collect(streamTurn(client, gatedRef, afterApprovalOffset));
    const asked = toAsk.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    expect(asked.question.prompt).toBe("Add a note for release-1?");

    const finished = await collect(
      answerQuestion(client, { ...gatedRef, callId: asked.interactionId!, answer: "looks good" })
    );
    expect(finished).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "gated_projected",
        output: { name: "release-1", waited: 0.05, note: "looks good", approvedBy: "alice" },
      })
    );
    expect(finished.at(-1)).toMatchObject({
      type: "turn.end",
      text: expect.stringContaining("Completed release-1 (looks good) by alice"),
    });

    const dynRef = { agent: "waiter", session: "dyn-wf-session" };
    const dynPaused = await collect(sendMessage(client, { ...dynRef, text: "call dynamic_workflow {}" }));
    const dynAsked = dynPaused.find((event): event is { type: "question.asked" } & AskedQuestion => event.type === "question.asked")!;
    expect(dynAsked.question.prompt).toBe("Approve dynamic for dyn-wf-session?");
    const dynDone = await collect(answerQuestion(client, { ...dynRef, callId: dynAsked.interactionId!, answer: "yes" }));
    expect(dynDone).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        tool: "dynamic_workflow",
        output: {
          snap: { session: "dyn-wf-session", count: 1 },
          answer: { status: "answered", text: "yes" },
        },
      })
    );
    expect(counters().dynamicPreview).toBe(1);

    const subRef = { agent: "waiter", session: "subagent-wf-ask" };
    const subPaused = await collect(
      sendMessage(client, {
        ...subRef,
        auth,
        approvals: true,
        text: 'call specialist {"message":"call child_confirm {}"}',
      })
    );
    expect(subPaused.at(-1)?.type).toBe("turn.paused");
    const [relayed] = await pendingInteractions(client, subRef, auth);
    expect(relayed?.request).toMatchObject({ kind: "question", prompt: "Child asks to proceed?" });
    const subOffset = await sessionStreamOffset(client, subRef);
    const childContext = "Client context:\nSelected region is north";
    await respond(client, {
      ...subRef, auth, answers: [{ interactionId: relayed!.interactionId, optionId: "yes" }], ephemeralContext: [childContext],
    });
    const subDone = await collect(streamTurn(client, subRef, subOffset));
    const resumed = mock.model.doStreamCalls.find(({ prompt }) => prompt.some((message) =>
      message.role === "tool" && message.content.some((part) => part.type === "tool-result" && part.toolName === "child_confirm")
    ));
    expect(JSON.stringify(resumed?.prompt)).toContain('"childProceeded":true');
    expect(resumed?.prompt.filter((message) =>
      message.role === "user" && JSON.stringify(message.content).includes("Selected region is north")
    )).toHaveLength(1);
    expect(subDone).toContainEqual(
      expect.objectContaining({
        type: "call.settled",
        outcome: "completed",
        output: `You said: ${childContext}`,
      })
    );

    const cancelRef = { agent: "waiter", session: "cancel-during-ask" };
    await collect(sendMessage(client, { ...cancelRef, text: 'call update_price {"sku":"STOP","price":1}' }));
    expect(await cancelTurn(client, cancelRef)).toEqual({ status: "accepted" });
    expect(await client.workflow.getHandle(sessionWorkflowId(cancelRef)).query(OPEN_QUESTION_QUERY)).toBeNull();
  });

  test("64-entry journal cap rejects before opening ctx.ask(), and missing workflowTool fails non-retryably", async () => {
    const capRef = { agent: "waiter", session: "cap-before-ask" };
    const events = await collect(sendMessage(client, { ...capRef, text: "call at_cap_ask {}" }));
    expect(events.some((event) => event.type === "question.asked")).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.error",
        tool: "at_cap_ask",
        message: expect.stringContaining("limit of 64"),
      })
    );
    expect(events.at(-1)?.type).toBe("turn.end");

    const activities = createActivities(registry);
    const actEnv = new MockActivityEnvironment();
    await expect(
      actEnv.run(activities.runTool, {
        agent: "waiter",
        tool: "update_price",
        callId: "c-legacy",
        input: { sku: "X", price: 1 },
        session: { sessionId: "s", turnId: "t", turnSequence: 0, auth: null, initiator: null },
      })
    ).rejects.toThrow("durable workflow tool execution");
  });

  test.each([
    ["deferred-confirm", 'call teve__tool {"name":"deferred_release","input":{"version":"v1"}}'],
    ["direct-confirm", 'call deferred_release {"version":"v1"}'],
  ])("a deferred workflow uses the target for approval, journal steps, questions and projection in %s", async (session, text) => {
    const ref = { agent: "waiter", session };
    const paused = await collect(sendMessage(client, { ...ref, text, auth, approvals: true }));
    expect(paused.at(-1)?.type).toBe("turn.paused");
    const call = paused.find((event) => event.type === "tool.call");
    expect(call).toMatchObject({ tool: "deferred_release", input: { version: "v1" } });
    expect(paused).toContainEqual(expect.objectContaining({
      type: "call.requested", capability: { kind: "tool", name: "deferred_release", label: "Apply v1" },
    }));
    expect(paused.findIndex((event) => event.type === "call.requested")).toBeLessThan(
      paused.findIndex((event) => event.type === "interaction.opened"),
    );
    expect(counters().preview).toBe(0);
    const [decision] = await pendingInteractions(client, ref, auth);
    expect(decision?.request.prompt).toBe("Review v1?");
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, answers: [{ interactionId: decision!.interactionId, optionId: "approve" }] });
    const events = await collect(streamTurn(client, ref, offset));
    const question = events.find((e) => e.type === "question.asked");
    expect(question?.question.prompt).toBe("Confirm v1?");
    expect(events.some((event) => event.type === "call.progress")).toBe(false);
    const completed = await collect(answerQuestion(client, { ...ref, callId: question!.interactionId!, answer: "yes" }));
    expect(completed).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "deferred_release", output: { applied: 1, by: "alice" }, label: "Applied v1 by alice",
    }));
    expect(completed.some((event) => event.type === "call.progress")).toBe(false);
    expect(completed.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Done by alice") });
    expect(counters()).toMatchObject({ preview: 1, apply: 1 });
    expect(await getMessages(client, ref)).toContainEqual(expect.objectContaining({
      role: "assistant",
      content: expect.arrayContaining([expect.objectContaining({
        type: "tool-call", toolCallId: call!.callId, toolName: "teve__tool", input: { name: "deferred_release", input: { version: "v1" } },
      })]),
    }));
  });

  test.each([
    ["reject-denied", 'call teve__tool {"name":"deferred_release","input":{"version":"denied"}}'],
    ["reject-42", 'call teve__tool {"name":"deferred_release","input":{"version":42}}'],
    ["direct-denied", 'call deferred_release {"version":"denied"}'],
    ["direct-invalid", 'call deferred_release {"version":42}'],
  ])("a denied or invalid catalog target cannot execute in %s", async (session, text) => {
    const out = await collect(sendMessage(client, { agent: "waiter", session, text, auth, approvals: true }));
    expect(out).toContainEqual(expect.objectContaining({ type: "tool.error", tool: "deferred_release" }));
    expect(out.some((event) => event.type === "call.progress")).toBe(false);
    expect(counters()).toMatchObject({ preview: 0, apply: 0 });
  });

  test.each([
    ["filtered", "submit", '{"key":"ready"}'],
    ["text-only", "submit", '{"key":"ready"}'],
    ["forced-search", "submit", '{"key":"ready"}'],
    ["unknown", "submit_other", '{"key":"ready"}'],
    ["array", "submit", "[]"],
  ])("an ineligible direct call stays unresolved in %s", async (session, toolName, input) => {
    const ref = { agent: "catalog", session };
    const text = "call " + toolName + " " + input;
    const out = await collect(sendMessage(client, { ...ref, text, auth, approvals: true }));
    expect(out.some((event) => event.type === "tool.call" || event.type === "turn.paused")).toBe(false);
    if (session === "text-only" || session === "forced-search") {
      const message = session === "text-only" ? "tool choice was none" : "required tool 'teve__search'";
      expect(out.at(-1)).toMatchObject({ type: "turn.error", message: expect.stringContaining(message) });
      return;
    }
    expect(out.at(-1)?.type).toBe("turn.end");
    expect(await getMessages(client, ref)).toContainEqual(expect.objectContaining({
      role: "assistant",
      content: expect.arrayContaining([expect.objectContaining({ type: "tool-call", toolName })]),
    }));
  });

  test("a malformed deferred wrapper reports a settled failure without running the target", async () => {
    const ref = { agent: "waiter", session: "invalid-wrapper" };
    const text = 'call teve__tool {"name":"deferred_release","input":{"version":"v1"},"extra":true}';
    const out = await collect(sendMessage(client, { ...ref, text, auth, approvals: true }));
    const failed = out.find((event) => event.type === "tool.error");
    expect(failed).toMatchObject({ tool: "deferred_release", message: expect.stringContaining("extra") });
    expect(out).toContainEqual(expect.objectContaining({ type: "call.settled", callId: failed!.callId, outcome: "failed" }));
    expect(out.some((event) => event.type === "call.started" || event.type === "turn.paused")).toBe(false);
    expect(counters()).toMatchObject({ preview: 0, apply: 0 });
  });

  test("a deferred JSON schema rejection is non-retryable even when retries are enabled", async () => {
    const ref = { agent: "waiter", session: "invalid-deferred-input" };
    const text = 'call teve__tool {"name":"deferred_read","input":{"version":42}}';
    const out = await collect(sendMessage(client, { ...ref, text, auth }));
    expect(out).toContainEqual(expect.objectContaining({ type: "tool.error", tool: "deferred_read" }));
    const { events } = await client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
    const failed = events?.find((event) => event.activityTaskFailedEventAttributes)?.activityTaskFailedEventAttributes;
    expect(failed?.failure?.applicationFailureInfo?.nonRetryable).toBe(true);
    const started = events?.find((event) => event.eventId?.toString() === failed?.startedEventId?.toString());
    expect(started?.activityTaskStartedEventAttributes?.attempt).toBe(1);
  });

  test("agent policy checks the dynamic target and rejects an answer from another caller", async () => {
    const ref = { agent: "catalog", session: "dynamic-approval" };
    const text = 'call teve__tool {"name":"submit","input":{"key":"ready"}}';
    const out = await collect(sendMessage(client, { ...ref, auth, text, approvals: true }));
    expect(out.at(-1)?.type).toBe("turn.paused");
    const [request] = await pendingInteractions(client, ref, auth);
    const answers = [{ interactionId: request!.interactionId, optionId: "approve" }];
    await expect(respond(client, { ...ref, auth: { ...auth, principalId: "other" }, answers })).rejects.toThrow();
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, answers });
    const done = await collect(streamTurn(client, ref, offset));
    expect(done).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "submit", output: { key: "ready", session: ref.session },
    }));
  });

  test("the HTTP approval card exposes the target and denial never starts its preview", async () => {
    const { session, delivery } = await eve.sessions.create({
      message: 'call teve__tool {"name":"deferred_release","input":{"version":"v2"}}',
    });
    const opening = await delivery.result();
    expect(opening.outcome).toBe("awaiting-input");
    const requested = (await session.snapshot()).events.find((event) => event.type === "call.requested");
    expect(requested?.data).toMatchObject({ capability: { name: "deferred_release" }, input: { version: "v2" } });
    const denied = await session.respond([{ interactionId: opening.interactions[0]!.interactionId, optionId: "deny" }]);
    await denied.result();
    expect(counters()).toMatchObject({ preview: 0, apply: 0 });
    expect(await pendingInteractions(client, { agent: "waiter", session: session.id }, auth)).toEqual([]);
  });
});
