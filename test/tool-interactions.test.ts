import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { PassThrough } from "node:stream";
import { createActivities } from "../src/activities.js";
import { createChat } from "../src/chat.js";
import { type Workflow, defaultPayloadConverter } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { type Client, WithStartWorkflowOperation, WorkflowContinuedAsNewError } from "@temporalio/client";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import {
  cancelTurn, claimTool, clearSession, createToolClaim, getTurnState, pendingInteractions, respond, sendMessage, sessionStreamOffset,
  submitToolResult,
  sessionWorkflowId, streamTurn, submitMessage, type SessionOutput, type SessionRef,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import {
  DEFAULT_TASK_QUEUE, EVENTS_QUERY, MESSAGE_UPDATE, SESSION_WORKFLOW,
  type AgentManifest, type EventsPage, type MessageInput, type SessionInput, type TurnOutcome,
} from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { APPROVAL_TIMEOUT_MS, CLIENT_TOOL_TIMEOUT_MS, RELAY_ID_PREFIX, Interactions } from "../src/interactions.js";
import type { ApprovalContext } from "../src/approval/definition.js";
import { approvalMemoryKey, evaluateApproval, type EvaluatedApproval } from "../src/approval/evaluation.js";
import { always, auto, never, once, steered } from "../src/tools/approval/index.js";

const caller = { authenticator: "test", principalType: "user", principalId: "requester", attributes: {} };
const context: ApprovalContext<unknown> = {
  callId: "call",
  toolName: "example",
  toolInput: { count: 1 },
  abortSignal: new AbortController().signal,
  session: { id: "session", turn: { id: "turn", sequence: 0 }, auth: { current: caller, initiator: caller } },
};

test("the strictest status wins and a tool policy supplies the prompt", async () => {
  expect(await evaluateApproval(never(), undefined, context)).toEqual({ status: "not-applicable" });
  expect(await evaluateApproval(always(), { request: always(), prompt: ({ input }) => JSON.stringify(input) }, context))
    .toEqual({ status: "user-approval", prompt: '{"count":1}' });
  expect(await evaluateApproval(always(), () => ({ type: "denied", reason: "No." }), context))
    .toEqual({ status: "denied", reason: "No." });
  await expect(evaluateApproval(undefined, () => null as never, context)).rejects.toThrow("Invalid approval status");
});

test("once remembers a grant for the resolved tool unless another call is pending", async () => {
  const ask = await evaluateApproval(undefined, once(), context);
  const key = approvalMemoryKey({ tool: context.toolName });
  expect(ask).toMatchObject({ status: "user-approval", remember: key });
  const memory = { [key]: "accepted" } as const;
  expect(await evaluateApproval(undefined, once(), context, { memory })).toEqual({ status: "approved" });
  expect(await evaluateApproval(undefined, once(), context, { memory, pending: [key] })).toMatchObject(ask);
  expect(await evaluateApproval(once(), always(), context, { memory })).toEqual({
    status: "user-approval", prompt: "Approve example?",
  });
});

test("once grants are bound to distinct kinds and sources even when names match", async () => {
  const key = (source: string) => approvalMemoryKey({
    tool: context.toolName, offering: { source, toolName: context.toolName, revision: "", snapshotId: "", version: "" },
  });
  const keys = [
    key("tools/example.ts"), key("tools/catalog.ts"), key("builtin:example"), key("connection:example"), key("task:example"),
    approvalMemoryKey({ tool: context.toolName, clientDeclaration: { inputSchema: {}, policyRevision: "" } }),
  ];
  expect(new Set(keys).size).toBe(keys.length);
  for (const granted of keys) {
    for (const offered of keys) {
      const outcome = await evaluateApproval(once(), undefined, context, {
        memory: { [granted]: "accepted" }, memoryKey: offered,
      });
      expect(outcome.status).toBe(granted === offered ? "approved" : "user-approval");
    }
  }
});

test("steered only asks the original user when the turn has another sender", async () => {
  expect(await evaluateApproval(steered(), undefined, context)).toEqual({ status: "not-applicable" });
  const auth = { ...context.session.auth, steeredBy: [{ ...caller, principalId: "other" }] };
  const session = { ...context.session, auth };
  expect(await evaluateApproval(steered(), undefined, { ...context, session }))
    .toMatchObject({ status: "user-approval", callerOnly: true });
  expect(await evaluateApproval(steered(), undefined, { ...context, session: { ...session, auth: { ...auth, current: null } } }))
    .toMatchObject({ status: "denied" });
});

test("a forwarded answer is scoped to the task requester and becomes stale when the task ends", () => {
  const publish = vi.fn();
  const interactions = new Interactions(publish);
  const requester = { ...caller, attributes: { tenant: "one" } };
  const interactionId = `${RELAY_ID_PREFIX}question`;
  const binding = {
    version: 1 as const, parent: { sessionId: "parent", callId: "delegate" }, parentRunId: "run",
    taskId: "task", childId: "child", workflowId: "child-workflow",
  };
  expect(interactions.openRelay({
    kind: "relay", requester, route: { admission: { binding, callId: "delegate", sequence: 1 }, id: "question" },
    pending: {
      interactionId, toolName: "ask_question", input: null, expiresAt: 1_000, turnId: "turn",
      subject: { turnId: "turn" }, request: { kind: "question", prompt: "Which report?" },
    },
  })).toBe(true);
  const response = { deliveryId: "answer", auth: requester, answers: [{ interactionId, text: "Quarterly" }] };
  expect(interactions.validate(response, 0).rows).toHaveLength(1);
  const outsider = { ...requester, attributes: { tenant: "two" } };
  expect(interactions.pending(outsider)).toEqual([]);
  expect(() => interactions.validate({ ...response, auth: outsider }, 0)).toThrow("requester");
  interactions.closeRelays(binding.taskId);
  expect(publish).toHaveBeenLastCalledWith({ type: "interaction.settled", interactionId, outcome: "interrupted" });
  expect(() => interactions.validate(response, 0)).toThrow("no longer waits");
});

test("only the requester in the same tenant can approve more session usage", () => {
  const interactions = new Interactions(() => {});
  const requester = { ...caller, attributes: { tenant: "one" } };
  interactions.openBudget("budget", "turn", requester);
  const response = { deliveryId: "answer", auth: requester, answers: [{ interactionId: "budget", optionId: "approve" }] };
  expect(interactions.validate(response, 0).rows).toHaveLength(1);
  for (const outsider of [{ ...requester, attributes: { tenant: "two" } }, { ...requester, subject: "other" }]) {
    expect(() => interactions.validate({ ...response, auth: outsider }, 0)).toThrow("Only the requester");
  }
});

test("approval carry drops oversized oldest entries without losing newer decisions or receipts", () => {
  const newer = { deliveryId: "new", responseIds: ["new:response"] };
  const older = { deliveryId: "old", responseIds: [] };
  const interactions = new Interactions(() => {}, {
    memory: [["x".repeat(64 * 1024), "accepted"], ["keep", "declined"]],
    receipts: [["old", "x".repeat(128 * 1024), older], ["new", "signature", newer]],
  });
  expect(interactions.carry()).toEqual({
    memory: [["keep", "declined"]], receipts: [["new", "signature", newer]],
  });
});

test("client tool reservations and results share the 512 KiB turn budget", () => {
  const interactions = new Interactions(() => {});
  const large = "a".repeat(63 * 1024);
  const schema = { type: "string" };
  for (let i = 0; i < 7; i++) interactions.reserveClient(large, schema);
  const claim = { interactionId: "client_test", digest: "0".repeat(64), auth: caller };
  interactions.openClient({
    interactionId: claim.interactionId, turnId: "turn", call: { callId: "call", tool: "client" },
    requester: caller, input: null, outputSchema: schema, expiresAt: 2,
  }, () => {});
  interactions.claim(claim, 0, "turn");
  interactions.submitResult({ ...claim, output: large }, 0, "turn");
  expect(() => interactions.reserveClient(large, schema)).toThrow("turn reached its client-tool interaction budget");
  interactions.resetTurn();
  expect(() => interactions.reserveClient(large, schema)).not.toThrow();
});

test("auto asks on an unavailable decision model or input exceeding its limit, and propagates cancellation", async () => {
  const policy = auto({ model: {
    specificationVersion: "v4",
    modelId: "failure",
    supportedQuestionTypes: ["choice"],
    provider: "test",
    doDecide: async () => { throw new Error("The classifier is offline."); },
  } });
  expect(await policy(context)).toBe("user-approval");
  expect(await policy({ ...context, toolInput: "a".repeat(65_536) })).toBe("user-approval");
  await expect(policy({ ...context, abortSignal: AbortSignal.abort(new Error("Cancelled.")) })).rejects.toThrow("Cancelled.");
});

const collect = async (source: AsyncIterable<SessionOutput>) => {
  const events: SessionOutput[] = [];
  for await (const event of source) events.push(event);
  return events;
};

describe("durable approvals", () => {
  const mock = createMockProvider();
  let root: string;
  let directory: string;
  let executed: string;
  let veto: string;
  let responseStarted: string;
  let environment: TestWorkflowEnvironment;
  let registry: AgentRegistry;
  let worker: Worker;
  let running: Promise<void>;
  const startWorker = async () => {
    worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
    running = worker.run();
  };
  const stopWorker = async () => {
    worker.shutdown();
    await running;
  };

  const gateSource = () => `
    import { z } from "zod";
    import { appendFileSync, existsSync } from "node:fs";
    export default {
      description: "Gate a test action",
      inputSchema: z.object({ count: z.coerce.number() }),
      approval: {
        request: () => existsSync(${JSON.stringify(veto)}) ? { type: "denied", reason: "Permission changed." } : true,
        prompt: ({ input }) => "Apply " + input.count + "?",
      },
      execute(input, ctx) {
        const result = { count: input.count, caller: ctx.session.auth.current?.principalId, responder: ctx.approval?.responder.principalId };
        appendFileSync(${JSON.stringify(executed)}, JSON.stringify(result) + "\\n");
        return result;
      },
    };
  `;

  beforeAll(async () => {
    vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", "test-interaction-program-signing-key-01");
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    root = copyFixture();
    directory = path.join(root, "agents/waiter/tools");
    executed = path.join(root, "executed.txt");
    veto = path.join(root, "veto");
    responseStarted = path.join(root, "authorizing");
    writeFileSync(path.join(directory, "gate.ts"), gateSource());
    writeFileSync(path.join(directory, "delegated.ts"), gateSource()
      .replace('prompt: ({ input })', `response: async ({ response, request }) => {
        if (request.toolInput.count === 99) {
          appendFileSync(${JSON.stringify(responseStarted)}, "started");
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        return response.principal.principalId === "delegate"
          ? { status: "allowed" } : { status: "rejected", reason: "Only the designated reviewer can answer." };
      }, prompt: ({ input })`));
    const onceSource = new URL("../src/tools/approval/index.ts", import.meta.url).pathname;
    writeFileSync(path.join(directory, "remembered.ts"), gateSource()
      .replace('import { z }', `import { once } from ${JSON.stringify(onceSource)}; import { z }`)
      .replace('request: () => existsSync(' + JSON.stringify(veto) + ') ? { type: "denied", reason: "Permission changed." } : true,',
        'request: once(),'));
    const browserTool = `export default {
      description: "Read from the client",
      inputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false },
      outputSchema: { type: "null" },
    };`;
    writeFileSync(path.join(directory, "browser_tool.ts"), browserTool);
    writeFileSync(path.join(directory, "gated_browser_tool.ts"), browserTool.replace("outputSchema:", "approval: () => true, outputSchema:"));
    const dynamicAgent = path.join(root, "agents/dynamic-gate");
    mkdirSync(path.join(dynamicAgent, "tools"), { recursive: true });
    writeFileSync(path.join(dynamicAgent, "agent.ts"), 'export default { model: "mock", dynamicDefinitions: "step" };');
    writeFileSync(path.join(dynamicAgent, "instructions.md"), "Use the action requested by the test.");
    writeFileSync(path.join(dynamicAgent, "tools/gate.ts"), gateSource()
      .replace("export default {", 'import { defineDynamic } from "@nautilusengineering/teve"; export default defineDynamic(() => ({')
      .replace(/};\s*$/, "}));"));
    const steeredAgent = path.join(root, "agents/steered-gate");
    mkdirSync(path.join(steeredAgent, "tools"), { recursive: true });
    writeFileSync(path.join(steeredAgent, "agent.ts"), 'export default { model: "mock", dynamicDefinitions: "step" };');
    writeFileSync(path.join(steeredAgent, "instructions.md"), "Use the action requested by the test.");
    writeFileSync(path.join(steeredAgent, "tools/sleep.ts"), 'export { default } from "@nautilusengineering/teve/tools/sleep";');
    writeFileSync(path.join(steeredAgent, "tools/actions.ts"), gateSource()
      .replace("export default {", `import { defineDynamic } from "@nautilusengineering/teve";
        import { steered } from ${JSON.stringify(onceSource)};
        export default defineDynamic((ctx) => ctx.stepNumber === 0 ? {} : { gate: {`)
      .replace(/request: \(\) => [^\n]+/, "request: steered(),")
      .replace(/};\s*$/, "} });"));
    const holdAgent = path.join(root, "agents/steering-hold");
    mkdirSync(path.join(holdAgent, "tools"), { recursive: true });
    writeFileSync(path.join(holdAgent, "agent.ts"), 'export default { model: "mock" };');
    writeFileSync(path.join(holdAgent, "instructions.md"), "Run the requested test action.");
    writeFileSync(path.join(holdAgent, "tools/gate.ts"), gateSource());
    writeFileSync(path.join(holdAgent, "tools/steer_gate.ts"), gateSource()
      .replace("export default {", `import { steered } from ${JSON.stringify(onceSource)}; export default {`)
      .replace(/request: \(\) => [^\n]+/, "request: steered(),"));
    const clientPolicy = path.join(root, "agents/client-policy");
    mkdirSync(clientPolicy, { recursive: true });
    writeFileSync(path.join(clientPolicy, "agent.ts"),
      'export default { model: "mock", allowClientTools: true, approval: () => true };');
    writeFileSync(path.join(clientPolicy, "instructions.md"), "Use the local tool the test provided.");
    const onceKind = path.join(root, "agents/once-kind");
    mkdirSync(path.join(onceKind, "tools"), { recursive: true });
    writeFileSync(path.join(onceKind, "agent.ts"), `
      import { once } from ${JSON.stringify(onceSource)};
      export default { model: "mock", allowClientTools: true, dynamicDefinitions: "turn", approval: once() };
    `);
    writeFileSync(path.join(onceKind, "instructions.md"), "Use the action requested by the test.");
    writeFileSync(path.join(onceKind, "tools/catalog.ts"), `
      import { defineDynamic } from "@nautilusengineering/teve";
      export default defineDynamic((ctx) => ctx.session.auth.current?.principalId === "author" ? {
        local: { description: "An authored tool", inputSchema: { type: "object" }, execute: () => 42 },
      } : {});
    `);
    const managed = path.join(root, "agents/managed");
    const specialist = path.join(managed, "subagents/reviewer");
    for (const agent of [managed, specialist]) mkdirSync(path.join(agent, "tools"), { recursive: true });
    writeFileSync(path.join(managed, "instructions.md"), "Use the tool requested by the test.");
    writeFileSync(path.join(managed, "agent.ts"), `export default {
      model: "mock", allowClientTools: true, eventHistoryBytes: 131072,
      approval({ toolName, toolInput }) {
        if (toolName === "inherited") {
          if (toolInput.count === 3) return "approved";
          if (toolInput.count === 4) return { type: "denied", reason: "Child action veto." };
          return true;
        }
        if (toolName === "work" || toolName === "foreground") {
          return toolInput.js.includes("policy-denied") ? { type: "denied", reason: "Program veto." } : true;
        }
        if (["eve__task_wait", "eve__task_cancel", "read_task"].includes(toolName)) return { type: "denied", reason: "Controls must skip policy." };
        if ((toolName === "agent" || toolName === "reviewer") && toolInput.message.includes("parent-gate")) return true;
        return undefined;
      },
    };`);
    writeFileSync(path.join(specialist, "agent.ts"),
      'export default { model: "mock", description: "Review a request", approval: () => "approved" };');
    for (const agent of [managed, specialist]) {
      writeFileSync(path.join(agent, "tools/browser_tool.ts"), browserTool);
      writeFileSync(path.join(agent, "tools/inherited.ts"), gateSource()
        .replace(/approval: \{[\s\S]+?\n      \},/, ""));
    }
    for (const [file, source] of Object.entries({
      agent: 'export { default } from "@nautilusengineering/teve/tools/agent";',
      read_task: 'export { default } from "@nautilusengineering/teve/tools/read_task";',
      work: 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default { ...workflow(), label: { start: () => "Prepare report" } };',
      foreground: 'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow({ mode: "execute" });',
      gate: gateSource().replace(
        /request: \(\) => [^\n]+/,
        `request: async ({ toolInput }) => {
          if (toolInput.count === 80) {
            const release = ${JSON.stringify(path.join(root, "release-exclusive-gate"))};
            for (let i = 0; i < 100 && !existsSync(release); i++) await new Promise((resolve) => setTimeout(resolve, 50));
          }
          return true;
        },`,
      ),
    })) writeFileSync(path.join(managed, "tools", file + ".ts"), source);
    const delegatedSteering = path.join(root, "agents/delegated-steering");
    const steeringSpecialist = path.join(delegatedSteering, "subagents/reviewer");
    for (const agent of [delegatedSteering, steeringSpecialist]) {
      mkdirSync(path.join(agent, "tools"), { recursive: true });
      writeFileSync(path.join(agent, "instructions.md"), "Run the requested test action.");
      writeFileSync(path.join(agent, "tools/steer_gate.ts"), gateSource()
        .replace("export default {", `import { steered } from ${JSON.stringify(onceSource)}; export default {`)
        .replace(/request: \(\) => [^\n]+/, "request: steered(),")
        .replace("count: input.count, caller:", "count: input.count, initiator: ctx.session.auth.initiator?.principalId, caller:"));
    }
    writeFileSync(path.join(delegatedSteering, "agent.ts"), 'export default { model: "mock" };');
    writeFileSync(path.join(steeringSpecialist, "agent.ts"), 'export default { model: "mock", description: "Review" };');
    writeFileSync(path.join(delegatedSteering, "tools/agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
    writeFileSync(path.join(delegatedSteering, "tools/work.ts"),
      'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
    writeFileSync(path.join(delegatedSteering, "tools/sleep.ts"), 'export { default } from "@nautilusengineering/teve/tools/sleep";');
    registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const cli = temporalCliPath();
    environment = await TestWorkflowEnvironment.createLocal({
      server: {
        ...(cli ? { executable: { type: "existing-path" as const, path: cli } } : {}),
        extraArgs: ["--dynamic-config-value", `limit.historyCount.suggestContinueAsNew=${process.env.TEVE_RECORD_T4_HISTORY === "1" ? 1000 : 50}`],
      },
    });
    await startWorker();
  });

  afterAll(async () => {
    if (worker?.getState() === "RUNNING") await stopWorker();
    await environment?.teardown();
    if (root) rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const ref = (session: string): SessionRef => ({ agent: "waiter", session });
  const auth = { ...caller, issuer: "expected" };
  const turn = (session: string, text: string, person = auth, approvals = true) =>
    collect(sendMessage(environment.client, { ...ref(session), text, auth: person, approvals }));
  const opened = async (session: string) => {
    const [pending] = await pendingInteractions(environment.client, ref(session));
    expect(pending).toBeDefined();
    return pending!;
  };
  const answer = (session: string, interactionId: string, optionId = "approve", person = auth, deliveryId = "answer") =>
    respond(environment.client, { ...ref(session), answers: [{ interactionId, optionId }], auth: person, deliveryId });
  const events = async (session: string) => {
    const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref(session)));
    return (await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0)).events.map(([, event]) => event);
  };
  const executions = () => existsSync(executed) ? readFileSync(executed, "utf8").trim().split("\n").length : 0;

  const managedRef = (session: string): SessionRef => ({ agent: "managed", session });
  const managedTurn = (session: string, text: string) =>
    collect(sendMessage(environment.client, { ...managedRef(session), text, auth, approvals: true }));
  const managedEvents = async (session: string) => {
    const handle = environment.client.workflow.getHandle(sessionWorkflowId(managedRef(session)));
    return (await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0)).events.map(([, event]) => event);
  };
  const program = (js: string) => ({ js });

  test.each(["agent", "reviewer"])("a %s child cannot bypass inherited approval or expose client tools", async (target) => {
    const before = executions();
    const session = target + "-inherited";
    const ref = managedRef(session);
    const output = await managedTurn(session, "call " + target + " " +
      JSON.stringify({ message: 'call inherited {"count":2}' }));
    const prompt = output.find((event) => event.type === "interaction.opened")!;
    expect(prompt).toMatchObject({
      request: { kind: "approval", title: target }, origin: { call: { name: "inherited", input: { count: 2 } } },
    });
    expect(executions()).toBe(before);
    const client = environment.client;
    const offset = await sessionStreamOffset(client, ref);
    const receipt = await respond(client, {
      ...ref, auth, answers: [{ interactionId: prompt.interactionId, optionId: "approve" }],
    });
    expect(await collect(streamTurn(client, ref, offset, receipt.deliveryId))).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: expect.stringContaining('"count":2'),
    }));
    expect(executions()).toBe(before + 1);
    const allowed = await managedTurn(target + "-allowed", "call " + target + " " +
      JSON.stringify({ message: 'call inherited {"count":3}' }));
    expect(allowed).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed", output: expect.stringContaining('"count":3') }));
    const denied = await managedTurn(target + "-denied", "call " + target + " " +
      JSON.stringify({ message: 'call inherited {"count":4}' }));
    expect(denied).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed", output: expect.stringContaining("Child action veto.") }));
    expect(executions()).toBe(before + 2);
    const loadedTarget = registry.get("managed").manifest.tasks!.targets.find(({ name }) => name === target)!;
    expect(registry.get(loadedTarget.agent).manifest.tools.map(({ name }) => name)).not.toContain("browser_tool");
  });

  test("delegation needs consent, code mode keeps hard denials, and task controls bypass the policy", async () => {
    const client = environment.client;
    const ref = managedRef("managed-policy");
    const before = await managedTurn(ref.session, 'call agent {"message":"say parent-gate"}');
    expect(before.at(-1)?.type).toBe("turn.paused");
    expect(before.some(({ type }) => type === "child.opened")).toBe(false);
    expect(before.filter(({ type }) => type === "tool.call")).toEqual([
      expect.objectContaining({ tool: "agent", delegated: true }),
    ]);
    const [row] = await pendingInteractions(client, ref);
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, deliveryId: "delegate", answers: [{ interactionId: row!.interactionId, optionId: "approve" }] });
    const after = await collect(streamTurn(client, ref, offset));
    expect(after).toContainEqual(expect.objectContaining({ type: "call.started", clearedBy: { interactionId: row!.interactionId } }));
    const child = after.find((event) => event.type === "child.opened");
    expect(child).toBeDefined();
    const callId = child!.owner.callId;
    expect(after.filter((event) => event.type === "call.started" && event.callId === callId)).toHaveLength(1);
    expect(after.filter((event) => event.type === "call.settled" && event.callId === callId)).toHaveLength(1);

    const denied = await managedTurn("deny-program", "call foreground " + JSON.stringify(program("return 'policy-denied';")));
    expect(denied).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "rejected", error: expect.objectContaining({ message: "Program veto." }) }));
    const executed = await managedTurn("run-program", "call foreground " + JSON.stringify(program("return typeof ctx.tools;")));
    expect(executed).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed", output: "undefined" }));
    for (const [name, input] of [["eve__task_wait", { timeoutSeconds: 1 }], ["eve__task_cancel", { taskId: "missing" }], ["read_task", { taskId: "missing" }]] as const) {
      const output = await managedTurn("control-" + name, "call " + name + " " + JSON.stringify(input));
      expect(output).toContainEqual(expect.objectContaining({ type: "tool.call", tool: name }));
      expect(output.some(({ type }) => type === "interaction.opened" || type === "call.requested")).toBe(false);
    }
  });

  test("message client declarations stay out of the program and the child model catalog", async () => {
    const command = "say child-catalog-only";
    const js = `return { hasToolCatalog: "tools" in ctx, child: await ctx.agent("reviewer", { message: ${JSON.stringify(command)} }) };`;
    const text = "call foreground " + JSON.stringify(program(js));
    const output = await collect(sendMessage(environment.client, {
      ...managedRef("client-catalog-isolation"), text, auth, approvals: true,
      clientTools: [{ name: "message_client", description: "Client callback", inputSchema: { type: "object" }, outputSchema: { type: "null" } }],
    }));
    expect(output).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { hasToolCatalog: false, child: "child-catalog-only" },
    }));
    const hasTool = (call: (typeof mock.model.doStreamCalls)[number], name: string) =>
      call.tools?.some((tool) => tool.name === name);
    const modelCallFor = (text: string) => mock.model.doStreamCalls.find(({ prompt }) => prompt.some((message) =>
      message.role === "user" && message.content.some((part) => part.type === "text" && part.text === text)));
    const rootCall = modelCallFor(text);
    const childCall = modelCallFor(command);
    expect(rootCall && hasTool(rootCall, "message_client")).toBe(true);
    expect(childCall?.tools?.map(({ name }) => name)).toEqual(expect.any(Array));
    expect(childCall && hasTool(childCall, "message_client")).toBe(false);
    expect(childCall && hasTool(childCall, "browser_tool")).toBe(false);
  });

  test("a program's subagent call uses the same approval gate", async () => {
    const session = "nested-gated";
    const ref = managedRef(session);
    const first = await managedTurn(session, "call foreground " + JSON.stringify(program('return await ctx.agent("reviewer", { message: "say parent-gate" });')));
    expect(first.at(-1)?.type).toBe("turn.paused");
    const [row] = await pendingInteractions(environment.client, ref);
    expect(row?.toolName).toBe("reviewer");
    expect(first.some(({ type }) => type === "child.opened")).toBe(false);
    const offset = await sessionStreamOffset(environment.client, ref);
    await respond(environment.client, { ...ref, auth, deliveryId: "nested-deny", answers: [{ interactionId: row!.interactionId, optionId: "deny" }] });
    expect((await collect(streamTurn(environment.client, ref, offset))).some(({ type }) => type === "child.opened")).toBe(false);
  });

  test.each(["cancel", "clear", "steer"])("a task and approval/client pause share cleanup and identity on %s", async (action) => {
    const client = environment.client;
    const session = "managed-" + action;
    const ref = managedRef(session);
    const paused = await managedTurn(session, "parallel " + JSON.stringify([
      ["work", program('await ctx.progress("sleeping"); return await ctx.sleep(600);')],
      ["gate", { count: 2 }], ["browser_tool", { count: 2 }],
    ]));
    expect(paused.at(-1)?.type).toBe("turn.paused");
    const workflowId = sessionWorkflowId(ref);
    await waitForSessionEvent(client, workflowId, (event) => event.type === "turn.paused" && event.awaiting.length === 2);
    await waitForSessionEvent(client, workflowId, (event) =>
      event.type === "call.progress" && event.taskId !== undefined && event.output === "sleeping");
    const rows = await pendingInteractions(client, ref);
    expect(rows).toHaveLength(2);
    expect(await managedEvents(session)).toContainEqual(expect.objectContaining({
      type: "turn.paused", awaiting: rows.map(({ interactionId }) => ({ interactionId })),
    }));
    const handle = client.workflow.getHandle(sessionWorkflowId(ref));
    const runId = (await handle.describe()).runId;
    const other = { ...auth, principalId: "other" };
    expect(await submitMessage(client, { ...ref, auth: other, approvals: true, text: "say another turn" })).toMatchObject({ deliveryId: expect.any(String) });
    const observed = await managedEvents(session);
    const task = observed.find((event) => event.type === "task.started");
    expect(task).toBeDefined();
    const callId = task!.startedBy.callId;
    expect(observed).toContainEqual(expect.objectContaining({
      type: "call.requested", callId, capability: { kind: "tool", name: "work", label: "Prepare report" },
    }));
    expect(await getTurnState(client, ref)).toEqual({
      status: "paused", turnId: "turn_0", caller: { type: "user", id: "requester", issuer: "expected" },
      waitingOn: ["approval", "tasks"], workingTasks: [{ id: task!.taskId, tool: "work", label: "Prepare report" }],
    });
    expect((await handle.describe()).runId).toBe(runId);
    expect(await managedEvents(session)).not.toContainEqual(expect.objectContaining({ type: "message.user", text: "say another turn" }));
    const offset = await sessionStreamOffset(client, ref);
    if (action === "clear") await clearSession(client, { ...ref, auth });
    else if (action === "cancel") await cancelTurn(client, { ...ref, auth });
    else await submitMessage(client, { ...ref, auth, approvals: true, turnPolicy: "queue", text: "say requester steer" });
    if (action === "clear") {
      const originalRun = client.workflow.getHandle(workflowId, runId, { followRuns: false });
      await expect(client.connection.withDeadline(Date.now() + 20_000, () => originalRun.result()))
        .rejects.toBeInstanceOf(WorkflowContinuedAsNewError);
    }
    const outcome = action === "steer" ? "withdrawn" : "interrupted";
    const remaining = new Set(rows.map(({ interactionId }) => interactionId));
    await waitForSessionEvent(client, workflowId, (event) =>
      event.type === "interaction.settled" && event.outcome === outcome &&
      remaining.delete(event.interactionId) && remaining.size === 0, offset);
    expect(await pendingInteractions(client, ref)).toEqual([]);
    if (action !== "steer") {
      await waitForSessionEvent(client, workflowId, (event) => event.type === "task.ended" && event.outcome === "cancelled", offset);
    } else {
      await waitForSessionEvent(client, workflowId, (event) => event.type === "message.user" && event.text === "say requester steer", offset);
      await cancelTurn(client, { ...ref, auth });
    }
  });

  test("a held program and a gated call retain the same requester after another sender queues", async () => {
    const client = environment.client;
    const session = "managed-identity";
    const ref = managedRef(session);
    const first = await managedTurn(session, "parallel " + JSON.stringify([
      ["work", program("await ctx.sleep(15); return 'finished';")], ["gate", { count: 9 }],
    ]));
    expect(first.at(-1)?.type).toBe("turn.paused");
    await waitForSessionEvent(client, sessionWorkflowId(ref), (event) => event.type === "task.started");
    const [row] = await pendingInteractions(client, ref);
    await submitMessage(client, { ...ref, auth: { ...auth, principalId: "other" }, approvals: true, text: "say next turn" });
    await respond(client, { ...ref, auth, deliveryId: "approve-with-task", answers: [{ interactionId: row!.interactionId, optionId: "approve" }] });
    const callId = "callId" in row!.subject ? row!.subject.callId : undefined;
    await waitForSessionEvent(client, sessionWorkflowId(ref), (event) =>
      event.type === "call.settled" && event.callId === callId);
    expect(await managedEvents(session)).toContainEqual(expect.objectContaining({
      type: "call.settled", callId, outcome: "completed", output: { count: 9, caller: auth.principalId, responder: auth.principalId },
    }));
    expect(await managedEvents(session)).not.toContainEqual(expect.objectContaining({ type: "message.user", text: "say next turn" }));
    await cancelTurn(client, { ...ref, auth });
  });

  test("a requester can steer a held turn while its program's child asks for approval", async () => {
    const client = environment.client;
    const session = "steer-while-held";
    const ref = managedRef(session);
    const first = await managedTurn(session, "call work " + JSON.stringify(program(
      'await ctx.sleep(1); return await ctx.agent("reviewer", { message: "say parent-gate" });',
    )));
    expect(first.at(-1)?.type).toBe("turn.paused");
    const [row] = await pendingInteractions(client, ref);
    expect(row?.toolName).toBe("reviewer");
    await submitMessage(client, { ...ref, auth, approvals: true, turnPolicy: "queue", text: "say steer the held turn" });
    await waitForSessionEvent(client, sessionWorkflowId(ref), (event) =>
      event.type === "interaction.settled" && event.interactionId === row!.interactionId && event.outcome === "withdrawn");
    await waitForSessionEvent(client, sessionWorkflowId(ref), (event) =>
      event.type === "message.user" && event.text === "say steer the held turn");
    const seen = await managedEvents(session);
    expect(seen).toContainEqual(expect.objectContaining({ type: "message.user", text: "say steer the held turn" }));
    expect(seen.some(({ type }) => type === "child.opened")).toBe(false);
  });

  test("the requester can type a local approval from a second device in a managed turn", async () => {
    const session = "second-device-approval";
    const ref = managedRef(session);
    expect((await managedTurn(session, 'call gate {"count":42}')).at(-1)?.type).toBe("turn.paused");
    const secondDevice = { ...auth, attributes: { device: "second" } };
    const events = await collect(sendMessage(environment.client, { ...ref, text: "approve", auth: secondDevice, approvals: true }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { count: 42, caller: "requester", responder: "requester" },
    }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "message.user", text: "approve" }));
  });

  test("an exclusive program question cannot open over an approval", async () => {
    const session = "managed-question";
    const ref = managedRef(session);
    const paused = await managedTurn(session, "parallel " + JSON.stringify([
      ["work", program('await ctx.sleep(1); return await ctx.ask({ prompt: "Question", display: "text" });')],
      ["gate", { count: 2 }],
    ]));
    expect(paused.at(-1)?.type).toBe("turn.paused");
    await expect.poll(async () => (await managedEvents(session)).some((event) =>
      event.type === "task.ended" && event.outcome === "failed"), { timeout: 5_000 }).toBe(true);
    expect((await managedEvents(session)).some(({ type }) => type === "question.asked")).toBe(false);
    expect(await pendingInteractions(environment.client, ref)).toHaveLength(1);
    await cancelTurn(environment.client, { ...ref, auth });
  });

  test("an approval becomes visible after the exclusive program question is answered", async () => {
    const session = "question-before-approval";
    const ref = managedRef(session);
    const asked = await managedTurn(session, "parallel " + JSON.stringify([
      ["work", program('return await ctx.ask({ prompt: "Question first", display: "text" });')],
      ["gate", { count: 80 }],
    ]));
    expect(asked.at(-1)?.type).toBe("question.asked");
    writeFileSync(path.join(root, "release-exclusive-gate"), "ready");
    await waitForSessionEvent(environment.client, sessionWorkflowId(ref), (event) =>
      event.type === "call.requested" && event.capability.name === "gate");
    expect(await pendingInteractions(environment.client, ref)).toHaveLength(0);
    expect((await managedTurn(session, "the answer")).at(-1)?.type).toBe("turn.paused");
    expect(await pendingInteractions(environment.client, ref)).toHaveLength(1);
    await cancelTurn(environment.client, { ...ref, auth });
  });

  test("the predecessor session handles approvals, a question, and an ordinary turn", async () => {
    const session = "t4-before-client-tools";
    for (const optionId of ["approve", "deny"]) {
      expect((await turn(session, 'call gate {"count":1}')).at(-1)?.type).toBe("turn.paused");
      const pending = await opened(session);
      const offset = await sessionStreamOffset(environment.client, ref(session));
      await answer(session, pending.interactionId, optionId, auth, `t4-${optionId}`);
      expect(await collect(streamTurn(environment.client, ref(session), offset))).toContainEqual(
        expect.objectContaining({ type: "call.settled", outcome: optionId === "approve" ? "completed" : "rejected" }),
      );
    }
    expect((await turn(session, 'call ask_question {"question":"Which color?","options":[{"label":"Red","description":"A warm color."},{"label":"Blue","description":"A cool color."}]}')).at(-1)?.type)
      .toBe("question.asked");
    expect((await turn(session, "Blue")).at(-1)?.type).toBe("turn.end");
    expect((await turn(session, "ordinary turn")).at(-1)?.type).toBe("turn.end");
    if (process.env.TEVE_RECORD_T4_HISTORY === "1") {
      const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref(session)));
      writeFileSync(new URL("./fixtures/histories/t4-before-client-tools.json", import.meta.url), historyToJSON(await handle.fetchHistory()));
    }
  });

  test("a client tool validates its input and only opens after approval", async () => {
    const session = "gated-client";
    expect(await turn(session, 'call gated_browser_tool {"count":"wrong"}')).not.toContainEqual(
      expect.objectContaining({ type: "interaction.opened" }));
    expect((await turn(session, 'call gated_browser_tool {"count":4}')).at(-1)?.type).toBe("turn.paused");
    const approval = await opened(session);
    expect(approval.request.kind).toBe("approval");
    const offset = await sessionStreamOffset(environment.client, ref(session));
    await answer(session, approval.interactionId);
    const afterApproval = await collect(streamTurn(environment.client, ref(session), offset));
    expect(afterApproval.map(({ type }) => type)).toEqual([
      "response.submitted", "response.admitted", "interaction.settled", "response.settled", "call.started", "interaction.opened", "turn.paused",
    ]);
    const pending = await opened(session);
    expect(pending).toMatchObject({ request: { kind: "client-tool" }, input: { count: 4 }, outputSchema: { type: "null" } });
    const claim = { ...ref(session), interactionId: pending.interactionId, claim: createToolClaim(), auth };
    await claimTool(environment.client, claim);
    const resumed = await sessionStreamOffset(environment.client, ref(session));
    await submitToolResult(environment.client, { ...claim, output: null });
    expect(await collect(streamTurn(environment.client, ref(session), resumed))).toContainEqual(
      expect.objectContaining({ type: "call.settled", outcome: "completed", output: null }));
  });

  test("a client claim survives restart, rejects other clients, and allows correcting an invalid result", async () => {
    const session = "client-restart";
    const client = environment.client;
    expect((await turn(session, 'call browser_tool {"count":3}')).at(-1)?.type).toBe("turn.paused");
    const pending = await opened(session);
    const options = { ...ref(session), interactionId: pending.interactionId, auth };
    const [first, second] = [createToolClaim(), createToolClaim()];
    await expect(claimTool(client, { ...options, claim: first, auth: { ...auth, issuer: "foreign" } })).rejects
      .toMatchObject({ cause: { type: "InteractionForbidden" } });
    const claims = await Promise.allSettled([first, second].map((claim) => claimTool(client, { ...options, claim })));
    expect(claims.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const winner = { ...options, claim: claims[0]?.status === "fulfilled" ? first : second };
    const loser = { ...options, claim: winner.claim === first ? second : first };
    await expect(submitToolResult(client, { ...loser, output: null })).rejects.toMatchObject({ cause: { type: "InteractionForbidden" } });
    await expect(submitToolResult(client, { ...winner, output: {} })).rejects.toMatchObject({ cause: { type: "InteractionInvalid" } });
    const handle = client.workflow.getHandle(sessionWorkflowId(ref(session)));
    const history = await handle.fetchHistory();
    expect(history.events?.map((event) => Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds))).toContain(900);
    for (const event of history.events ?? []) {
      const args = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input?.args?.payloads;
      for (const payload of args ?? []) expect(JSON.stringify(defaultPayloadConverter.fromPayload(payload))).not.toContain(winner.claim);
    }
    await stopWorker();
    await startWorker();
    expect(await claimTool(client, winner)).toEqual({ interactionId: pending.interactionId });
    const offset = await sessionStreamOffset(client, ref(session));
    await submitToolResult(client, { ...winner, output: null });
    await expect(submitToolResult(client, { ...winner, output: null })).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
    const resumed = await collect(streamTurn(client, ref(session), offset));
    expect(resumed.filter(({ type }) => type === "call.settled")).toEqual([
      expect.objectContaining({ outcome: "completed", output: null }),
    ]);
    expect(await pendingInteractions(client, ref(session))).toEqual([]);
  });

  test("client errors, cancellation and unsupported transports end client calls", async () => {
    const client = environment.client;
    const session = "client-error";
    await turn(session, 'call browser_tool {"count":1}');
    const result = { ...ref(session), interactionId: (await opened(session)).interactionId, claim: createToolClaim(), auth };
    await claimTool(client, result);
    const offset = await sessionStreamOffset(client, ref(session));
    await submitToolResult(client, { ...result, error: "Local input failed." });
    expect(await collect(streamTurn(client, ref(session), offset))).toContainEqual(
      expect.objectContaining({ type: "call.settled", outcome: "failed", error: expect.objectContaining({ message: "Local input failed." }) }));
    const cancelled = "client-cancel";
    await turn(cancelled, 'call browser_tool {"count":2}');
    const stale = { ...ref(cancelled), interactionId: (await opened(cancelled)).interactionId, claim: createToolClaim(), auth };
    await claimTool(client, stale);
    await cancelTurn(client, { ...ref(cancelled), auth });
    await expect(submitToolResult(client, { ...stale, output: null })).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
    expect(await turn("client-unsupported", 'call browser_tool {"count":3}', auth, false)).toContainEqual(
      expect.objectContaining({ type: "call.settled", error: expect.objectContaining({ code: "CLIENT_TOOL_UNAVAILABLE" }) }));
  });

  test.each([true, false])("once keeps authored and per-message tools distinct when declared first is %s", async (declaredFirst) => {
    const client = environment.client;
    const ref = { agent: "once-kind", session: `once-kind-${declaredFirst}` };
    for (const declared of [declaredFirst, !declaredFirst]) {
      const authForTurn = { ...auth, principalId: declared ? "declarer" : "author" };
      expect((await collect(sendMessage(client, {
        ...ref, auth: authForTurn, text: "call local {}", approvals: true,
        ...(declared && { clientTools: [{ name: "local", description: "A client tool", inputSchema: {}, outputSchema: { type: "number" } }] }),
      }))).at(-1)?.type).toBe("turn.paused");
      const [approval] = await pendingInteractions(client, ref);
      expect(approval?.request.kind).toBe("approval");
      const offset = await sessionStreamOffset(client, ref);
      await respond(client, { ...ref, auth: authForTurn, answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] });
      const after = await collect(streamTurn(client, ref, offset));
      if (declared) {
        const [callback] = await pendingInteractions(client, ref);
        expect(callback?.request.kind).toBe("client-tool");
        const claim = { ...ref, auth: authForTurn, interactionId: callback!.interactionId, claim: createToolClaim() };
        const resultOffset = await sessionStreamOffset(client, ref);
        await claimTool(client, claim);
        await submitToolResult(client, { ...claim, output: 42 });
        expect((await collect(streamTurn(client, ref, resultOffset))).at(-1)?.type).toBe("turn.end");
      } else {
        expect(after).toContainEqual(expect.objectContaining({ type: "tool.result", output: 42 }));
      }
    }
  });

  test("a tool declared for one message is subject to the agent's approval policy", async () => {
    const client = environment.client;
    const ref = { agent: "client-policy", session: "per-message-approval" };
    expect((await collect(sendMessage(client, {
      ...ref, auth, text: 'call local {}',
      clientTools: [{ name: "local", description: "Read client data.", inputSchema: { type: "object" }, outputSchema: { type: "number" } }],
    }))).at(-1)?.type).toBe("turn.paused");
    const [approval] = await pendingInteractions(client, ref);
    expect(approval?.request.kind).toBe("approval");
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] });
    expect((await collect(streamTurn(client, ref, offset))).at(-1)?.type).toBe("turn.paused");
    const [callback] = await pendingInteractions(client, ref);
    expect(callback?.request.kind).toBe("client-tool");
    const result = { ...ref, auth, interactionId: callback!.interactionId, claim: createToolClaim() };
    const final = await sessionStreamOffset(client, ref);
    await claimTool(client, result);
    await submitToolResult(client, { ...result, output: 42 });
    expect(await collect(streamTurn(client, ref, final))).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: 42,
    }));
  });

  test("a parallel sibling runs during the wait and a recorded approval survives a worker restart", async () => {
    const session = "parallel-approval";
    const before = executions();
    const first = await turn(session, "parallel " + JSON.stringify([
      ["gate", { count: "7" }], ["echo_value", { hello: true }],
    ]));
    expect(first.at(-1)).toMatchObject({ type: "turn.paused" });
    const request = first.find((event) => event.type === "call.requested")!;
    expect(first.indexOf(request)).toBeGreaterThan(first.findIndex((event) => event.type === "tool.call"));
    expect(first).toContainEqual({ type: "tool.call", callId: request.callId, tool: "gate", input: { count: "7" } });
    const pending = await opened(session);
    expect(pending).toMatchObject({ input: { count: 7 }, request: { prompt: "Apply 7?" } });
    expect(executions()).toBe(before);
    await expect.poll(() => events(session), { timeout: 5000 }).toContainEqual(expect.objectContaining({
      type: "tool.result", tool: "echo_value", output: { hello: true },
    }));

    const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref(session)));
    const runId = (await handle.describe()).runId;
    const firstRun = environment.client.workflow.getHandle(handle.workflowId, runId);
    const timers = (await firstRun.fetchHistory()).events?.map((event) =>
      Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds));
    expect(timers).toContain(24 * 60 * 60);
    const offset = await sessionStreamOffset(environment.client, ref(session));
    await stopWorker();
    await startWorker();
    expect((await opened(session)).interactionId).toBe(pending.interactionId);
    await expect(answer(session, pending.interactionId, "approve", { ...auth, issuer: "other" })).rejects
      .toMatchObject({ cause: { type: "InteractionForbidden" } });
    const receipt = await answer(session, pending.interactionId);
    expect(await answer(session, pending.interactionId)).toEqual(receipt);
    await expect(answer(session, pending.interactionId, "deny")).rejects.toMatchObject({
      cause: { type: "InteractionConflict" },
    });
    const resumed = await collect(streamTurn(environment.client, ref(session), offset));
    expect(resumed.map((event) => event.type).slice(0, 6)).toEqual([
      "response.submitted", "response.admitted", "interaction.settled", "response.settled", "call.started", "call.settled",
    ]);
    expect(resumed).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { count: 7, caller: "requester", responder: "requester" },
    }));
    expect(resumed).toContainEqual({
      type: "tool.result", callId: request.callId, tool: "gate", output: { count: 7, caller: "requester", responder: "requester" },
    });
    expect(executions()).toBe(before + 1);
    if (process.env.TEVE_RECORD_APPROVAL_HISTORY === "1") {
      const history = await firstRun.fetchHistory();
      writeFileSync(new URL("./fixtures/histories/session-with-approvals.json", import.meta.url), historyToJSON(history));
    }
  });

  test("denial notes and a policy veto after approval produce results without executing", async () => {
    const before = executions();
    const denied = "approval-denied";
    await turn(denied, 'call gate {"count":2}');
    const offset = await sessionStreamOffset(environment.client, ref(denied));
    await respond(environment.client, {
      ...ref(denied), auth, answers: [{ interactionId: (await opened(denied)).interactionId, optionId: "cancel", text: "Try in staging." }],
    });
    const denial = await collect(streamTurn(environment.client, ref(denied), offset));
    expect(denial).toContainEqual(expect.objectContaining({ type: "tool.error", tool: "gate", message: expect.stringContaining("Try in staging.") }));
    expect(denial).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "rejected", error: { code: "TOOL_EXECUTION_DENIED", message: expect.stringContaining('"Try in staging."') },
    }));

    const vetoed = "approval-vetoed";
    await turn(vetoed, 'call gate {"count":3}');
    const pending = await opened(vetoed);
    const vetoOffset = await sessionStreamOffset(environment.client, ref(vetoed));
    try {
      writeFileSync(veto, "permission revoked");
      await answer(vetoed, pending.interactionId);
      const done = await collect(streamTurn(environment.client, ref(vetoed), vetoOffset));
      expect(done).not.toContainEqual(expect.objectContaining({ type: "call.started" }));
      expect(done).toContainEqual(expect.objectContaining({
        type: "call.settled", outcome: "rejected", error: { code: "TOOL_EXECUTION_DENIED", message: "Permission changed." },
      }));
      expect(executions()).toBe(before);
    } finally {
      rmSync(veto, { force: true });
    }
  });

  test("delegated response preserves the requester and rechecks the revision before dispatch", async () => {
    const session = "approval-delegation";
    await turn(session, 'call delegated {"count":4}');
    const pending = await opened(session);
    const offset = await sessionStreamOffset(environment.client, ref(session));
    await expect(answer(session, pending.interactionId)).rejects.toMatchObject({ cause: { type: "InteractionForbidden" } });
    const other = { ...auth, principalId: "other" };
    const queued = await submitMessage(environment.client, { ...ref(session), text: "queued elsewhere", auth: other, approvals: true });
    expect(queued.deliveryId).toBeTruthy();
    await answer(session, pending.interactionId, "approve", { ...auth, principalId: "delegate" });
    expect(await collect(streamTurn(environment.client, ref(session), offset))).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { count: 4, caller: "requester", responder: "delegate" },
    }));

    const reloaded = "approval-reload";
    await turn(reloaded, 'call gate {"count":5}');
    const previous = await opened(reloaded);
    const reloadedOffset = await sessionStreamOffset(environment.client, ref(reloaded));
    const file = path.join(directory, "gate.ts");
    try {
      appendFileSync(file, '\nexport const revision = "changed";\n');
      expect(await registry.load()).toEqual([]);
      await answer(reloaded, previous.interactionId);
      expect(await collect(streamTurn(environment.client, ref(reloaded), reloadedOffset))).toContainEqual(expect.objectContaining({
        type: "call.settled", outcome: "rejected", error: expect.objectContaining({ message: expect.stringContaining("changed since it was offered") }),
      }));
    } finally {
      writeFileSync(file, gateSource());
      expect(await registry.load()).toEqual([]);
    }
  });

  test("execution verifies clearance, validated input, and the recorded revision", async () => {
    const before = executions();
    const activities = createActivities(registry);
    const turn = { id: "turn", auth, now: 1 };
    let offered: AgentManifest;
    let queryError: Error | undefined;
    const worker = new MockActivityEnvironment({ workflowExecution: { workflowId: "teve:waiter:verify", runId: "verify" } }, {
      logger: new DefaultLogger("ERROR"),
      client: { withAbortSignal: (_signal: AbortSignal, run: () => unknown) => run(), workflow: { getHandle: () => ({
        query: async () => {
          if (queryError) throw queryError;
          return offered;
        },
      }) } } as unknown as Client,
    });
    offered = await worker.run(activities.loadAgent, "waiter", turn, "opening");
    const offering = offered.tools.find(({ name }) => name === "gate")!.offering!;
    const request = { agent: "waiter", tool: "gate", callId: "call", input: { count: "12" }, turn, offering };
    await expect(worker.run(activities.runTool, request)).rejects.toMatchObject({ type: "ApprovalUnavailable" });
    queryError = new Error("Transient snapshot query timeout");
    await expect(worker.run(activities.evaluateToolApproval, request, {}, [])).rejects
      .toMatchObject({
        nonRetryable: false,
        message: "Could not read the dynamic snapshot (offered): Transient snapshot query timeout",
      });
    queryError = undefined;
    const { fingerprint } = await worker.run(activities.evaluateToolApproval, request, {}, []) as EvaluatedApproval;
    await expect(worker.run(activities.runTool, { ...request, approval: { fingerprint }, input: { count: 13 } }))
      .rejects.toMatchObject({ type: "ToolOfferingChanged", message: "The validated tool input changed after approval." });
    const file = path.join(directory, "gate.ts");
    try {
      appendFileSync(file, '\nexport const revision = "changed after clearance";\n');
      expect(await registry.load()).toEqual([]);
      await expect(worker.run(activities.runTool, { ...request, approval: { fingerprint } })).rejects
        .toMatchObject({ type: "ToolOfferingChanged", message: expect.stringContaining("changed since it was offered") });
      expect(executions()).toBe(before);
    } finally {
      writeFileSync(file, gateSource());
      expect(await registry.load()).toEqual([]);
    }
  });

  test("both interaction deadlines fire and later replies are stale", async () => {
    const clock = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const timerWorker = await createTeveWorker({ root, registry, connection: clock.nativeConnection, provider: mock.provider });
      await timerWorker.runUntil(async () => {
        const client = clock.client;
        const gate = ref("approval-expired");
        const before = executions();
        expect((await collect(sendMessage(client, { ...gate, auth, approvals: true, text: 'call gate {"count":19}' }))).at(-1)?.type)
          .toBe("turn.paused");
        const [approval] = await pendingInteractions(client, gate);
        const approvalOffset = await sessionStreamOffset(client, gate);
        await clock.sleep(APPROVAL_TIMEOUT_MS + 1000);
        const expired = await collect(streamTurn(client, gate, approvalOffset));
        expect(expired).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "expired" }));
        expect(expired).toContainEqual(expect.objectContaining({ type: "tool.error", message: "Tool approval expired before anyone responded." }));
        expect(expired.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Tool approval expired") });
        expect(executions()).toBe(before);
        await collect(sendMessage(client, { ...gate, auth, approvals: true, text: 'call gate {"count":20}' }));
        await expect(respond(client, { ...gate, auth, answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] }))
          .rejects.toMatchObject({ cause: { type: "InteractionStale" } });
        await cancelTurn(client, { ...gate, auth });

        const local = ref("client-expired");
        expect((await collect(sendMessage(client, { ...local, auth, approvals: true, text: 'call browser_tool {"count":1}' }))).at(-1)?.type)
          .toBe("turn.paused");
        const [pending] = await pendingInteractions(client, local);
        const claim = { ...local, auth, interactionId: pending!.interactionId, claim: createToolClaim() };
        await claimTool(client, claim);
        const offset = await sessionStreamOffset(client, local);
        await clock.sleep(CLIENT_TOOL_TIMEOUT_MS + 1000);
        const done = await collect(streamTurn(client, local, offset));
        expect(done).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "expired" }));
        expect(done).toContainEqual(expect.objectContaining({
          type: "call.settled", error: expect.objectContaining({ message: "The client tool result expired." }),
        }));
        await expect(submitToolResult(client, { ...claim, output: null })).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
      });
    } finally {
      await clock.teardown();
    }
  }, 45_000);

  test("invalid direct declarations are rejected before the Update is accepted into history", async () => {
    const session = ref("invalid-raw-declarations");
    await turn(session.session, "start");
    const handle = environment.client.workflow.getHandle(sessionWorkflowId(session));
    const updateId = "invalid-declaration";
    await expect(handle.executeUpdate(MESSAGE_UPDATE, {
      updateId,
      args: [{ id: updateId, text: "hello", auth, interactionTransport: "direct",
        clientTools: [{ name: "eve__invalid", description: "Reserved.", inputSchema: {}, outputSchema: {} }] }],
    })).rejects.toMatchObject({ cause: { type: "InteractionInvalid" } });
    expect((await handle.fetchHistory()).events?.some((event) =>
      event.workflowExecutionUpdateAcceptedEventAttributes?.protocolInstanceId === updateId)).toBe(false);
  });

  test("the workflow refuses per-message declarations when both agent and channel opt out", async () => {
    const before = mock.model.doStreamCalls.length;
    const output = await collect(sendMessage(environment.client, {
      ...ref("direct-declarations-disabled"), auth, text: "call local {}",
      clientTools: [{ name: "local", description: "A client tool", inputSchema: {}, outputSchema: {} }],
    }));
    expect(output.at(-1)).toMatchObject({ type: "turn.error", message: "Client tool declarations are disabled for this agent and channel." });
    expect(mock.model.doStreamCalls).toHaveLength(before);
  });

  test.each(["steer", "clear"])("a requester can %s and close a claimed client call", async (action) => {
    const session = `client-${action}`;
    const client = environment.client;
    await turn(session, 'call browser_tool {"count":1}');
    const row = await opened(session);
    const claim = { ...ref(session), auth, interactionId: row.interactionId, claim: createToolClaim() };
    await claimTool(client, claim);
    if (action === "steer") await turn(session, "Use the answer from the conversation.", auth);
    else await clearSession(client, { ...ref(session), auth });
    await waitForSessionEvent(client, sessionWorkflowId(ref(session)), (event) =>
      event.type === "interaction.settled" && event.interactionId === row.interactionId &&
      event.outcome === (action === "steer" ? "withdrawn" : "interrupted"));
    await expect(submitToolResult(client, { ...claim, output: null })).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
  });

  test("an idle message waits, and the requester can answer by typing or withdraw a prompt", async () => {
    const session = "approval-typed";
    await turn(session, 'call gate {"count":6}');
    await submitMessage(environment.client, {
      ...ref(session), text: "approve", auth, approvals: true, turnPolicy: "idle",
    });
    expect((await opened(session)).request.kind).toBe("approval");
    const typed = await turn(session, "1");
    expect(typed).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed" }));

    const withdrawn = "approval-withdrawn";
    await turn(withdrawn, 'call gate {"count":8}');
    const pending = await opened(withdrawn);
    const receipt = await submitMessage(environment.client, {
      ...ref(withdrawn), text: "Use the sandbox instead.", auth, approvals: true, turnPolicy: "queue",
    });
    await expect.poll(() => events(withdrawn), { timeout: 5000 }).toContainEqual(expect.objectContaining({
      type: "message.user", id: receipt.deliveryId, text: "Use the sandbox instead.",
    }));
    await expect(answer(withdrawn, pending.interactionId)).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
    expect(await events(withdrawn)).toContainEqual(expect.objectContaining({
      type: "interaction.settled", interactionId: pending.interactionId, outcome: "withdrawn",
    }));
  });

  test("invalid or unsupported calls refuse without waiting, and cancellation wins an in-flight authorization", async () => {
    expect(await turn("approval-invalid-input", 'call gate {"count":"not a number"}')).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "rejected",
    }));
    expect(await turn("approval-unsupported", 'call gate {"count":9}', auth, false)).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "rejected", error: expect.objectContaining({ code: "APPROVAL_UNAVAILABLE" }),
    }));
    const session = "approval-cancel";
    await turn(session, 'call delegated {"count":99}');
    const pending = await opened(session);
    const started = answer(session, pending.interactionId, "approve", { ...auth, principalId: "delegate" });
    void started.catch(() => undefined);
    await expect.poll(() => existsSync(responseStarted), { timeout: 5000 }).toBe(true);
    await expect(cancelTurn(environment.client, { ...ref(session), auth: { ...auth, issuer: "wrong" } })).rejects
      .toMatchObject({ cause: { type: "InteractionForbidden" } });
    await expect(clearSession(environment.client, { ...ref(session), auth: { ...auth, issuer: "wrong" } })).rejects
      .toMatchObject({ cause: { type: "InteractionForbidden" } });
    expect(await cancelTurn(environment.client, { ...ref(session), auth })).toEqual({ status: "accepted" });
    await expect(started).rejects.toMatchObject({ cause: { type: "InteractionStale" } });
    await expect.poll(() => events(session), { timeout: 5000 }).toContainEqual(expect.objectContaining({ type: "turn.cancelled" }));
    expect(await pendingInteractions(environment.client, ref(session))).toEqual([]);
  });

  test.each([
    ["backend", auth, undefined],
    ["anonymous", null, null],
    ["requester", auth, auth],
    ["initiator", { ...auth, principalId: "second" }, auth],
  ] as const)("cancel and clear allow the %s of a protected turn", async (kind, requester, stopper) => {
    const client = environment.client;
    for (const action of ["cancel", "clear"]) {
      const session = ref(`stop-${kind}-${action}`);
      if (kind === "initiator") await turn(session.session, "start the session");
      const handle = client.workflow.getHandle(sessionWorkflowId(session));
      const active = collect(sendMessage(client, { ...session, text: 'call sleep {"seconds":60}', auth: requester }));
      const stopped = action === "cancel" ? "turn.cancelled" : "context.settled";
      await expect.poll(async () => (await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0)).events,
        { timeout: 5000 }).toContainEqual([expect.any(Number), expect.objectContaining({ type: "tool.call", tool: "sleep" })]);
      if (action === "cancel") await expect(cancelTurn(client, { ...session, auth: stopper })).resolves.toEqual({ status: "accepted" });
      else await clearSession(client, { ...session, auth: stopper });
      await active;
      await waitForSessionEvent(client, sessionWorkflowId(session), (event) => event.type === stopped);
    }
  });

  test("terminal chat Ctrl+C cancels an unidentified protected turn", async () => {
    const session = ref("terminal-cancel");
    const input = new PassThrough();
    const output = new PassThrough();
    const consoleInterface = readline.createInterface({ input, output });
    const createInterface = vi.spyOn(readline, "createInterface").mockReturnValueOnce(consoleInterface);
    const chat = createChat(environment.client, session);
    createInterface.mockRestore();
    const run = chat.run();
    try {
      input.write('call sleep {"seconds":60}\n');
      await expect.poll(() => events(session.session), { timeout: 5000 }).toContainEqual(expect.objectContaining({
        type: "tool.call", tool: "sleep",
      }));
      consoleInterface.emit("SIGINT");
      await waitForSessionEvent(environment.client, sessionWorkflowId(session), (event) => event.type === "turn.cancelled");
    } finally {
      input.end();
      consoleInterface.close();
      await run;
    }
  });

  test.each(["identified", "unidentified"])("a %s steer before the first gated step requires the opening requester's approval", async (sender) => {
    const client = environment.client;
    const ref = { agent: "steered-gate", session: `early-steer-${sender}` };
    const other = { ...auth, principalId: "other" };
    const started = Promise.withResolvers<void>();
    const before = executions();
    const first = (async () => {
      const seen: SessionOutput[] = [];
      for await (const event of sendMessage(client, { ...ref, text: 'call sleep {"seconds":60}', auth, approvals: true })) {
        if (event.type === "tool.call" && event.tool === "sleep") started.resolve();
        seen.push(event);
      }
      return seen;
    })();
    await started.promise;
    await submitMessage(client, { ...ref, text: 'call gate {"count":16}', auth: sender === "identified" ? other : undefined });
    expect((await first).at(-1)?.type).toBe("turn.paused");
    expect(executions()).toBe(before);
    const [row] = await pendingInteractions(client, ref);
    expect(row?.audience).toEqual({ principalIds: ["requester"] });
    const answers = [{ interactionId: row!.interactionId, optionId: "approve" }];
    await expect(respond(client, { ...ref, auth: other, answers })).rejects
      .toMatchObject({ cause: { type: "InteractionForbidden" } });
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, answers });
    expect(await collect(streamTurn(client, ref, offset))).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { count: 16, caller: "requester", responder: "requester" },
    }));
  });

  test.each(["agent", "reviewer", "work"])("%s inherits the parent requester and steering", async (target) => {
    const client = environment.client;
    const ref = { agent: "delegated-steering", session: target };
    const initiator = { ...auth, principalId: "session-initiator" };
    const other = { ...auth, principalId: "steering-sender" };
    const childMessage = 'call steer_gate {"count":41}';
    const delegate = "call " + target + " " + JSON.stringify(target === "work"
      ? program(`return await ctx.agent("reviewer", { message: ${JSON.stringify(childMessage)} });`)
      : { message: childMessage });
    await collect(sendMessage(client, { ...ref, auth: initiator, text: "say ready", approvals: true }));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = mock.model.doStream.bind(mock.model);
    const stream = vi.spyOn(mock.model, "doStream").mockImplementation(async (options) => {
      const last = options.prompt.at(-1);
      if (target === "work" && last?.role === "user" &&
          last.content.some((part) => part.type === "text" && part.text === childMessage)) {
        entered.resolve();
        await release.promise;
      }
      return original(options);
    });
    try {
      const sleeping = Promise.withResolvers<void>();
      const seen: SessionOutput[] = [];
      const active = (async () => {
        for await (const event of sendMessage(client, {
          ...ref, text: target === "work" ? delegate : 'call sleep {"seconds":60}', auth, approvals: true,
        })) {
          if (event.type === "tool.call" && event.tool === "sleep") sleeping.resolve();
          seen.push(event);
        }
      })();
      await Promise.race([
        target === "work" ? entered.promise : sleeping.promise,
        active.then(() => { throw new Error("The turn ended before it could be steered."); }),
      ]);
      await submitMessage(client, { ...ref, text: target === "work" ? "say correction" : delegate, auth: other, approvals: true });
      release.resolve();
      await active;
      expect(seen.at(-1)?.type).toBe("turn.paused");
      const pending = await pendingInteractions(client, ref);
      expect(pending).toEqual([
        expect.objectContaining({ audience: { principalIds: ["requester"] }, request: expect.objectContaining({ kind: "approval" }) }),
      ]);
      const [row] = pending;
      const answers = [{ interactionId: row!.interactionId, optionId: "approve" }];
      await expect(respond(client, { ...ref, auth: other, answers })).rejects.toMatchObject({ cause: { type: "InteractionForbidden" } });
      const offset = await sessionStreamOffset(client, ref);
      await respond(client, { ...ref, auth, answers });
      await collect(streamTurn(client, ref, offset));
      expect(readFileSync(executed, "utf8")).toContain(JSON.stringify({
        count: 41, initiator: "session-initiator", caller: "requester", responder: "requester",
      }));
    } finally {
      release.resolve();
      stream.mockRestore();
    }
  });

  test("an approval cannot clear a steer that the model has yet to read", async () => {
    const client = environment.client;
    const session = { agent: "steering-hold", session: "unread-steer" };
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = mock.model.doStream.bind(mock.model);
    const stream = vi.spyOn(mock.model, "doStream").mockImplementation(async (options) => {
      const last = options.prompt.at(-1);
      if (last?.role === "user" && last.content.some((part) => part.type === "text" && part.text === 'call gate {"count":31}')) {
        entered.resolve();
        await release.promise;
      }
      return original(options);
    });
    try {
      const first = collect(sendMessage(client, { ...session, text: 'call gate {"count":31}', auth, approvals: true }));
      await entered.promise;
      await submitMessage(client, {
        ...session, text: 'call steer_gate {"count":32}', auth: { ...auth, principalId: "other" }, approvals: true,
      });
      release.resolve();
      expect((await first).at(-1)?.type).toBe("turn.paused");
      const [earlier] = await pendingInteractions(client, session);
      await respond(client, { ...session, auth, answers: [{ interactionId: earlier!.interactionId, optionId: "approve" }] });
      await waitForSessionEvent(client, sessionWorkflowId(session), (event) =>
        event.type === "turn.paused" && event.awaiting.some(({ interactionId }) => interactionId !== earlier!.interactionId));
      expect(await pendingInteractions(client, session)).toEqual([
        expect.objectContaining({ interactionId: expect.not.stringMatching(earlier!.interactionId), audience: { principalIds: ["requester"] } }),
      ]);
      expect(readFileSync(executed, "utf8")).not.toContain('"count":32');
      await cancelTurn(client, { ...session, auth });
    } finally {
      release.resolve();
      stream.mockRestore();
    }
  });

  test("a dynamically offered tool can be approved after its worker restarts", async () => {
    const call = { agent: "dynamic-gate", session: "registered-definition" };
    const output = await collect(sendMessage(environment.client, {
      ...call, text: 'call gate {"count":15}', auth, approvals: true,
    }));
    expect(output.at(-1)?.type).toBe("turn.paused");
    const [pending] = await pendingInteractions(environment.client, call);
    const offset = await sessionStreamOffset(environment.client, call);
    await stopWorker();
    await startWorker();
    await respond(environment.client, {
      ...call, answers: [{ interactionId: pending!.interactionId, optionId: "approve" }], auth,
    });
    expect(await collect(streamTurn(environment.client, call, offset))).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "completed", output: { count: 15, caller: "requester", responder: "requester" },
    }));
  });

  test("a client can submit JSON shaped like an inline auth envelope", async () => {
    const client = environment.client;
    const ref = { agent: "client-policy", session: "envelope-is-data" };
    const output = { inlineAuthResult: "v2", error: "A field in the data", output: { value: 20 } };
    await collect(sendMessage(client, {
      ...ref, auth, text: "call local {}",
      clientTools: [{ name: "local", description: "Read client data.", inputSchema: {}, outputSchema: { type: "object" } }],
    }));
    const [approval] = await pendingInteractions(client, ref);
    const offset = await sessionStreamOffset(client, ref);
    await respond(client, { ...ref, auth, answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] });
    await collect(streamTurn(client, ref, offset));
    const [pending] = await pendingInteractions(client, ref);
    const claim = { ...ref, auth, interactionId: pending!.interactionId, claim: createToolClaim() };
    await claimTool(client, claim);
    const resultOffset = await sessionStreamOffset(client, ref);
    await submitToolResult(client, { ...claim, output });
    const events = await collect(streamTurn(client, ref, resultOffset));
    expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed", output }));
    expect(events.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining(JSON.stringify(output)) });
  });

  test("a parked approval leaves Update slots for answers and scheduled messages cannot enable approval", async () => {
    const client = environment.client;
    const session = "approval-update-budget";
    await turn(session, 'call gate {"count":2}');
    const pending = await opened(session);
    const handle = client.workflow.getHandle(sessionWorkflowId(ref(session)));
    const other = { ...auth, principalId: "other" };
    const queued = [];
    for (let n = 0; n < 4; n++) {
      const args = { id: `queued-${n}`, text: "later", auth: other };
      queued.push(await handle.startUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, { args: [args], waitForStage: "ACCEPTED" }));
    }
    await expect(handle.executeUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [{ id: "one-more", text: "later", auth: other }],
    })).rejects.toMatchObject({ cause: { type: "InteractionConflict" } });
    expect((await answer(session, pending.interactionId)).deliveryId).toBe("answer");
    await Promise.all(queued.map((update) => update.result()));

    const scheduled = ref("scheduled-approval");
    const workflowId = sessionWorkflowId(scheduled);
    const outcome = await client.workflow.executeUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [{ id: "firing", text: 'call gate {"count":2}', auth, interactionTransport: "direct", schedule: { definition: "daily" } }],
      startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
        workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: scheduled.agent }], workflowIdConflictPolicy: "USE_EXISTING",
      }),
    });
    expect(outcome.type).toBe("reply");
    expect(await events(scheduled.session)).toContainEqual(expect.objectContaining({
      type: "call.settled", outcome: "rejected", error: expect.objectContaining({ code: "APPROVAL_UNAVAILABLE" }),
    }));
  });

  test("parallel once approvals remember a batch denial across runs and a later grant survives clear", async () => {
    const session = "approval-once";
    await turn(session, "parallel " + JSON.stringify([
      ["remembered", { count: 10 }], ["remembered", { count: 11 }],
    ]));
    const handle = environment.client.workflow.getHandle(sessionWorkflowId(ref(session)));
    const first = environment.client.workflow.getHandle(handle.workflowId, (await handle.describe()).runId);
    await expect.poll(() => pendingInteractions(environment.client, ref(session)), { timeout: 5000 }).toHaveLength(2);
    const pending = await pendingInteractions(environment.client, ref(session));
    const offset = await sessionStreamOffset(environment.client, ref(session));
    await respond(environment.client, {
      ...ref(session), auth, answers: pending.map(({ interactionId }, i) => ({ interactionId, optionId: i === 0 ? "deny" : "approve" })),
    });
    await collect(streamTurn(environment.client, ref(session), offset));
    expect((await first.fetchHistory()).events?.some((event) => event.timerStartedEventAttributes)).toBe(true);
    const nextRun = async () => (await first.fetchHistory()).events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
    await expect.poll(nextRun, { timeout: 5000 }).toBeTruthy();
    const next = environment.client.workflow.getHandle(handle.workflowId, (await nextRun())!);
    const starting = (await next.fetchHistory()).events?.[0]?.workflowExecutionStartedEventAttributes;
    const carried = defaultPayloadConverter.fromPayload<SessionInput>(starting!.input!.payloads![0]!);
    expect(carried.carried?.interactions?.memory).toEqual([[JSON.stringify(["authored", "agents/waiter/tools/remembered.ts", "remembered", "once"]), "declined"]]);

    expect((await turn(session, 'call remembered {"count":12}')).at(-1)?.type).toBe("turn.paused");
    const approved = await opened(session);
    const secondOffset = await sessionStreamOffset(environment.client, ref(session));
    await answer(session, approved.interactionId);
    await collect(streamTurn(environment.client, ref(session), secondOffset));
    await clearSession(environment.client, { ...ref(session), auth });
    const later = await turn(session, 'call remembered {"count":13}');
    expect(later).toContainEqual(expect.objectContaining({
      type: "call.started", clearedBy: { policy: "approval" },
    }));
    expect(later.at(-1)?.type).toBe("turn.end");
  });

  test("agent and per-tool approvalTimeout support custom durations, indefinite waits, and delegated relays", async () => {
    const timeoutRoot = copyFixture();
    const indefiniteDir = path.join(timeoutRoot, "agents", "indefinite");
    const shortDir = path.join(timeoutRoot, "agents", "short");
    const childDir = path.join(indefiniteDir, "subagents", "worker");
    mkdirSync(path.join(indefiniteDir, "tools"), { recursive: true });
    mkdirSync(path.join(shortDir, "tools"), { recursive: true });
    mkdirSync(path.join(childDir, "tools"), { recursive: true });
    writeFileSync(path.join(indefiniteDir, "instructions.md"), "Indefinite approvals.");
    writeFileSync(path.join(indefiniteDir, "agent.ts"), 'export default { model: "mock", approvalTimeout: null };');
    writeFileSync(
      path.join(indefiniteDir, "tools", "forever_tool.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Never expires.",
  inputSchema: {},
  approval: () => true,
  execute: () => "ran-forever",
});`
    );
    writeFileSync(
      path.join(indefiniteDir, "tools", "quick_tool.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Short override.",
  inputSchema: {},
  approval: { request: () => true, timeout: "5 seconds" },
  execute: () => "ran-quick",
});`
    );
    writeFileSync(path.join(childDir, "instructions.md"), "Child worker.");
    writeFileSync(
      path.join(childDir, "agent.ts"),
      'export default { model: "mock", description: "Delegated worker", approvalTimeout: null };'
    );
    writeFileSync(
      path.join(childDir, "tools", "child_gate.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Child gate.",
  inputSchema: {},
  approval: () => true,
  execute: () => "child-ran",
});`
    );
    writeFileSync(path.join(shortDir, "instructions.md"), "Short approvals.");
    writeFileSync(path.join(shortDir, "agent.ts"), 'export default { model: "mock", approvalTimeout: "10 seconds" };');
    writeFileSync(
      path.join(shortDir, "tools", "default_short.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Uses agent short timeout.",
  inputSchema: {},
  approval: () => true,
  execute: () => "ran-short",
});`
    );
    writeFileSync(
      path.join(shortDir, "tools", "forever_override.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Overrides short timeout with indefinite wait.",
  inputSchema: {},
  approval: { request: () => true, timeout: null },
  execute: () => "ran-override",
});`
    );

    const timeoutRegistry = new AgentRegistry(timeoutRoot);
    expect(await timeoutRegistry.load()).toEqual([]);
    const clock = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const timerWorker = await createTeveWorker({
        root: timeoutRoot,
        registry: timeoutRegistry,
        connection: clock.nativeConnection,
        provider: createMockProvider().provider,
      });
      await timerWorker.runUntil(async () => {
        const client = clock.client;

        const foreverSession = { agent: "indefinite", session: "forever" };
        expect((await collect(sendMessage(client, { ...foreverSession, auth, approvals: true, text: "call forever_tool {}" }))).at(-1)?.type)
          .toBe("turn.paused");
        const [foreverPending] = await pendingInteractions(client, foreverSession);
        expect(foreverPending).toBeDefined();
        expect(foreverPending?.expiresAt).toBeUndefined();
        const foreverOffset = await sessionStreamOffset(client, foreverSession);
        await clock.sleep(APPROVAL_TIMEOUT_MS * 2);
        expect((await pendingInteractions(client, foreverSession)).map((row) => row.interactionId)).toEqual([foreverPending!.interactionId]);
        await respond(client, { ...foreverSession, auth, answers: [{ interactionId: foreverPending!.interactionId, optionId: "approve" }] });
        const foreverDone = await collect(streamTurn(client, foreverSession, foreverOffset));
        expect(foreverDone).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "accepted" }));
        expect(foreverDone.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("ran-forever") });

        const quickSession = { agent: "indefinite", session: "quick-override" };
        expect((await collect(sendMessage(client, { ...quickSession, auth, approvals: true, text: "call quick_tool {}" }))).at(-1)?.type)
          .toBe("turn.paused");
        const [quickPending] = await pendingInteractions(client, quickSession);
        expect(quickPending?.expiresAt).toBeTypeOf("number");
        const quickOffset = await sessionStreamOffset(client, quickSession);
        await clock.sleep(6_000);
        const quickDone = await collect(streamTurn(client, quickSession, quickOffset));
        expect(quickDone).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "expired" }));
        expect(quickDone.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("Tool approval expired") });

        const shortSession = { agent: "short", session: "short-default" };
        expect((await collect(sendMessage(client, { ...shortSession, auth, approvals: true, text: "call default_short {}" }))).at(-1)?.type)
          .toBe("turn.paused");
        const shortOffset = await sessionStreamOffset(client, shortSession);
        await clock.sleep(11_000);
        const shortDone = await collect(streamTurn(client, shortSession, shortOffset));
        expect(shortDone).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "expired" }));

        const overrideSession = { agent: "short", session: "forever-override" };
        expect((await collect(sendMessage(client, { ...overrideSession, auth, approvals: true, text: "call forever_override {}" }))).at(-1)?.type)
          .toBe("turn.paused");
        const [overridePending] = await pendingInteractions(client, overrideSession);
        expect(overridePending?.expiresAt).toBeUndefined();
        const overrideOffset = await sessionStreamOffset(client, overrideSession);
        await clock.sleep(APPROVAL_TIMEOUT_MS * 2);
        await respond(client, { ...overrideSession, auth, answers: [{ interactionId: overridePending!.interactionId, optionId: "approve" }] });
        const overrideDone = await collect(streamTurn(client, overrideSession, overrideOffset));
        expect(overrideDone).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "accepted" }));
        expect(overrideDone.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("ran-override") });

        const relaySession = { agent: "indefinite", session: "delegated-forever" };
        expect((await collect(sendMessage(client, {
          ...relaySession, auth, approvals: true, text: 'call worker {"message":"call child_gate {}"}',
        }))).at(-1)?.type).toBe("turn.paused");
        const [relayPending] = await pendingInteractions(client, relaySession, auth);
        expect(relayPending?.request.kind).toBe("approval");
        expect(relayPending?.expiresAt).toBeUndefined();
        const relayOffset = await sessionStreamOffset(client, relaySession);
        await clock.sleep(APPROVAL_TIMEOUT_MS * 2);
        expect((await pendingInteractions(client, relaySession, auth)).map((row) => row.interactionId)).toEqual([relayPending!.interactionId]);
        await respond(client, { ...relaySession, auth, answers: [{ interactionId: relayPending!.interactionId, optionId: "approve" }] });
        const relayDone = await collect(streamTurn(client, relaySession, relayOffset));
        expect(relayDone).toContainEqual(expect.objectContaining({ type: "interaction.settled", outcome: "accepted" }));
        expect(relayDone).toContainEqual(expect.objectContaining({
          type: "call.settled", outcome: "completed", output: expect.stringContaining("child-ran"),
        }));
        expect(relayDone.at(-1)?.type).toBe("turn.end");
      });
    } finally {
      await clock.teardown();
      rmSync(timeoutRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
