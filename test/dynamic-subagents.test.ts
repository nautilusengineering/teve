import { createTeveWorker } from "../src/worker.js";
import { sendMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { createMockProvider } from "./mock-model.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createActivities } from "../src/activities.js";
import { applyStepDelta } from "../src/dynamic-state.js";
import { sameChild } from "../src/execution/tasks/table.js";
import { CHILD_ADMIT, type ChildBinding } from "../src/execution/tasks/types.js";
import { AgentRegistry } from "../src/loader.js";
import { defineRemoteAgent } from "../src/define.js";
import { allowsRemote, readRemoteAgent } from "../src/subagents/definition.js";
import { SESSION_WORKFLOW, taskWorkflowId, type AgentManifest, type DynamicFrame, type PreparedModelStep } from "../src/types.js";

const root = mkdtempSync(path.join(import.meta.dirname, ".tmp-"));
const registry = new AgentRegistry(root);
const auth = { authenticator: "test", principalType: "user", principalId: "alice", attributes: { tenant: "a" } };
const other = { ...auth, attributes: { tenant: "b" } };
const parentId = "teve:parent:session";
const binding: ChildBinding = {
  version: 1, taskId: "task", childId: "child", parentRunId: "run", workflowId: taskWorkflowId("run", "child"),
  parent: { sessionId: parentId, callId: "first" },
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const dir = path.join(root, "agents", "parent");
  mkdirSync(path.join(dir, "subagents", "review"), { recursive: true });
  writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "parent-model" };');
  writeFileSync(path.join(dir, "instructions.md"), "Parent instructions.");
  writeFileSync(path.join(dir, "subagents/review/instructions.md"), "Private review instructions.");
  writeFileSync(path.join(dir, "subagents/review/agent.ts"), `
    import { defineDynamic, defineAgent } from "@nautilusengineering/teve";
    export default defineDynamic(ctx => ctx.session.auth.current?.attributes.tenant === "a" && !ctx.stepNumber
      ? defineAgent({ description: "Review", model: ctx.model.id + "-review" }) : null);
  `);
  writeFileSync(path.join(dir, "subagents/peer.ts"), `
    import { defineDynamic } from "@nautilusengineering/teve";
    export default defineDynamic(ctx => ctx.stepNumber === 2 ? null : {
      kind: "remote", agent: "other/subagents/expert", taskQueue: "trusted-queue",
      description: "Consult an expert", authorize: auth => auth.attributes.tenant === "a",
    });
  `);
  expect(await registry.load()).toEqual([]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

async function session(caller = auth) {
  const frame: DynamicFrame = {
    turn: { id: "turn", auth: caller, now: 1 }, identity: { initiator: caller, current: caller },
    input: [], messages: [], stepNumber: 0,
  };
  let recorded: AgentManifest;
  const signal = vi.fn(async () => undefined);
  const signalWithStart = vi.fn(async () => undefined);
  const getHandle = vi.fn(() => ({
    signal,
    query: async (_name: string, _id: string, part: string) => {
      if (part === "frame") return frame;
      if (part === "offered" || part === "recorded") return recorded;
      return undefined;
    },
  }));
  const env = new MockActivityEnvironment({ workflowExecution: { workflowId: parentId, runId: "run" } }, {
    logger: new DefaultLogger("ERROR"),
    client: {
      withAbortSignal: (_signal: AbortSignal, run: () => unknown) => run(),
      workflow: { signalWithStart, getHandle },
    } as unknown as Client,
  });
  const activities = createActivities(registry);
  recorded = await env.run(activities.loadAgent, "parent", frame.turn, "opening") as AgentManifest;
  const step = async (number: number) => {
    frame.stepNumber = number;
    const id = `step-${number}`;
    const prepared = await env.run(activities.resolveModelStep, "parent", recorded.dynamicDefinitions!.revision, id, "previous") as PreparedModelStep;
    recorded = applyStepDelta(recorded, id, prepared.delta!);
    return recorded;
  };
  return { env, frame, step, signal, signalWithStart, getHandle };
}

test("offers are scoped to each caller and model step, with an isolated child model and prompt", async () => {
  const allowed = await session();
  const first = await allowed.step(0);
  const review = first.tasks!.targets.find(({ name }) => name === "review")!;
  expect(review.specialistModel).toBe("parent-model-review");
  expect(first.tools.filter((tool) => tool.workflow === "agent").map(({ name }) => name)).toEqual(["peer", "review"]);
  expect(JSON.stringify(first)).not.toContain("trusted-queue");
  const child = await registry.resolve(review.agent, {
    child: { ...binding, specialistModel: review.specialistModel }, sessionId: binding.workflowId,
    turn: allowed.frame.turn, messages: async () => [], abortSignal: new AbortController().signal,
  });
  expect(child.manifest).toMatchObject({ model: "parent-model-review", instructions: "Private review instructions." });
  expect(child.manifest.tasks).toBeUndefined();
  await expect(registry.resolve(review.agent, {
    sessionId: binding.workflowId, turn: allowed.frame.turn, messages: async () => [], abortSignal: new AbortController().signal,
  })).rejects.toThrow(/selected by its parent/);
  expect((await allowed.step(1)).tasks?.targets.map(({ name }) => name)).toEqual(["peer"]);
  expect((await allowed.step(2)).tasks?.targets).toEqual([]);
  const denied = await (await session(other)).step(0);
  expect(denied.tasks?.targets).toEqual([]);
  expect(denied.tools.some((tool) => tool.workflow === "agent")).toBe(false);
});

test("a cold worker restores the authorized route and resumes only the matching child", async () => {
  const { env, frame, step, signalWithStart, signal, getHandle } = await session();
  const first = await step(0);
  const target = first.tasks!.targets.find(({ name }) => name === "peer")!;
  const tool = first.tools.find(({ name }) => name === "peer")!;
  const request = {
    agent: "parent", tool: "peer", turn: frame.turn, offering: tool.offering, callId: "first",
    input: { message: "ask", agent: "bad", taskQueue: "untrusted", url: "https://invalid.invalid", credentials: "ignored" },
  };
  const admission = { binding: { ...binding, route: target.route }, auth, callId: "first", sequence: 1, message: "ask" };
  const cold = createActivities(registry);
  await env.run(cold.admitChild, target.agent, admission, request);
  expect(signalWithStart).toHaveBeenCalledWith(SESSION_WORKFLOW, expect.objectContaining({
    taskQueue: "trusted-queue", workflowId: binding.workflowId,
    args: [{ agent: "other/subagents/expert", child: admission.binding }],
  }));
  expect(JSON.stringify(signalWithStart.mock.calls)).not.toContain("ignored");
  const follow = { ...admission, callId: "next", sequence: 2, message: "follow up" };
  await env.run(cold.admitChild, target.agent, follow, { ...request, callId: "next" });
  expect(getHandle).toHaveBeenCalledWith(binding.workflowId);
  expect(signal).toHaveBeenCalledWith(CHILD_ADMIT, follow);
  expect(signalWithStart).toHaveBeenCalledTimes(1);
  const changed = { ...admission.binding, route: "another" };
  expect(sameChild(changed, admission.binding)).toBe(false);
  await expect(env.run(cold.admitChild, target.agent, { ...follow, binding: changed }, request)).rejects.toThrow(/available/);
  await expect(env.run(cold.admitChild, target.agent, { ...follow, auth: other }, request)).rejects.toThrow(/available/);
  await expect(env.run(cold.admitChild, target.agent, follow, { ...request, offering: undefined })).rejects.toThrow(/available/);
  expect(signal).toHaveBeenCalledTimes(1);
});

test("remote declarations reject URL transports, credentials, anonymous callers and failed policy checks", () => {
  const route = defineRemoteAgent({
    description: "Review", agent: "peer/subagents/review", taskQueue: "private", authorize: () => true,
  });
  expect(readRemoteAgent(route, "peer.ts")).toEqual(route);
  expect(() => readRemoteAgent({ ...route, url: "https://invalid.invalid" }, "peer.ts")).toThrow(/Unknown key/);
  expect(() => readRemoteAgent({ ...route, headers: {} }, "peer.ts")).toThrow(/Unknown key/);
  expect(() => readRemoteAgent({ ...route, agent: "root" }, "peer.ts")).toThrow(/internal agent/);
  expect(allowsRemote(route, null)).toBe(false);
  expect(allowsRemote(route, { ...auth, principalType: "anonymous" })).toBe(false);
  expect(allowsRemote({ ...route, authorize() { throw new Error("policy failed"); } }, auth)).toBe(false);
});

test("routes the child to the configured worker and never starts it for another tenant", async () => {
  const peerRoot = path.join(root, "peer-worker");
  const peerDir = path.join(peerRoot, "agents", "other");
  const expert = path.join(peerDir, "subagents", "expert");
  mkdirSync(expert, { recursive: true });
  writeFileSync(path.join(peerDir, "agent.ts"), 'export default { model: "mock" };');
  writeFileSync(path.join(peerDir, "instructions.md"), "Remote root.");
  writeFileSync(path.join(expert, "agent.ts"), 'export default { model: "mock", description: "Expert" };');
  writeFileSync(path.join(expert, "instructions.md"), "Remote expert.");
  const remote = new AgentRegistry(peerRoot);
  expect(await remote.load()).toEqual([]);
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const parent = createMockProvider({ "parent-model": { provider: "mock" }, "parent-model-review": { provider: "mock" } });
  const peer = createMockProvider();
  const primary = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider: parent.provider });
  const secondary = await createTeveWorker({
    root: peerRoot, registry: remote, connection: env.nativeConnection, provider: peer.provider, taskQueue: "trusted-queue",
  });
  const running = Promise.all([primary.run(), secondary.run()]);
  try {
    for (const [session, caller, tool] of [["wrong", other, "peer"], ["authorized", auth, "peer"], ["local", auth, "review"]] as const) {
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, {
        agent: "parent", session, auth: caller, text: 'call ' + tool + ' {"message":"say received"}', signal: AbortSignal.timeout(15_000),
      })) events.push(event);
      if (caller === other) {
        expect(events.some((event) => event.type === "child.opened")).toBe(false);
        expect(peer.model.doStreamCalls).toHaveLength(0);
      } else {
        expect(events).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "completed", output: "received" }));
      }
    }
    expect(peer.model.doStreamCalls).toHaveLength(1);
    expect(parent.models["parent-model-review"]!.doStreamCalls).toHaveLength(1);
  } finally {
    primary.shutdown();
    secondary.shutdown();
    await running;
    await env.teardown();
  }
});
