import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createTeveRouteHandlers, type SessionAccess } from "../src/channels/eve.js";
import { createChannelHandler, type ChannelHandler } from "../src/channels/host.js";
import { TEVE_CREATE_OPERATION_ID, TEVE_CREATE_OPERATION_PATH, TEVE_CREATE_OPERATION_SCOPE } from "../src/http-client.js";
import { serveChannels } from "../src/channels/server.js";
import { temporalCliPath } from "../src/connect.js";
import { defineRemoteAgent } from "../src/define.js";
import { createTeveWorker, AgentRegistry } from "../src/worker.js";
import { Client } from "../src/vendor/eve/client/client.js";
import { readNdjsonStream } from "../src/vendor/eve/client/ndjson.js";
import { sessionWorkflowId } from "../src/client.js";
import { createMockProvider } from "./mock-model.js";
import type { SessionAuthContext } from "../src/channels/shims/channel.js";

const deployment = { authenticator: "test", principalType: "service", principalId: "dispatcher", attributes: {} };
const operator = { authenticator: "test", principalType: "user", principalId: "operator", attributes: { tenant: "acme" } };
const otherUser = { ...operator, principalId: "other-user", attributes: { tenant: "other" } };
const callerToken = "test-dispatcher-secret";
const auth = async (request: Request) => {
  const token = request.headers.get("authorization");
  if (token === `Bearer ${callerToken}`) return deployment;
  if (token === "Bearer another-deployment") return { ...deployment, principalId: "another-dispatcher" };
  if (token === "Bearer operator") return operator;
  if (token === "Bearer other-user") return otherUser;
  return null;
};
const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const post = (url: string, body: object, token = "operator") =>
  fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

let root: string;
let env: TestWorkflowEnvironment;
let peerEnv: TestWorkflowEnvironment;
let registry: AgentRegistry;
let local: Server;
let remote: Server;
let workers: Worker[] = [];
let running: Promise<void>[] = [];
let observed: Array<{
  path: string; body?: Record<string, unknown>; auth: string | null; attempt: string | null; offset: number;
}> = [];
const receivers = new Map<string, string>();
const parents = new Map<string, string>();
const localMock = createMockProvider();
const remoteMock = createMockProvider();
const remotePrincipals: SessionAuthContext[] = [];
let restartGate: Promise<void> | undefined;
const resumedUsage = { inputTokens: 151, outputTokens: 17, cacheReadTokens: 10, cacheWriteTokens: 0, costUsd: 0.25 };
let heldAdmission: { admitted: () => void; release: Promise<void> } | undefined;
let anonymousHandler: ChannelHandler;
const durablePath = "/receiver" + TEVE_CREATE_OPERATION_PATH;
const localStream = localMock.model.doStream.bind(localMock.model);
localMock.model.doStream = (options) => localStream({
  ...options,
  prompt: options.prompt.filter((message) => message.role !== "user" ||
    !message.content.some((part) => part.type === "text" && part.text.startsWith("[Tasks]"))),
});
const remoteStream = remoteMock.model.doStream.bind(remoteMock.model);
remoteMock.model.doStream = async (options) => {
  if (JSON.stringify(options.prompt).includes("say resumed")) await restartGate;
  return remoteStream({
    ...options,
    prompt: options.prompt.map((message) => message.role !== "user" ? message : {
      ...message,
      content: message.content.map((part) => part.type === "text" && part.text.startsWith('You are the subagent "')
        ? { ...part, text: part.text.split("\nCaller message:\n")[1] ?? part.text } : part),
    }),
  });
};

async function startParentWorker() {
  const worker = await createTeveWorker({
    root, connection: env.nativeConnection, taskQueue: "parent-queue", provider: localMock.provider,
  });
  workers[0] = worker;
  running[0] = worker.run();
}

const parentWorkflow = (session: string) => env.client.workflow.getHandle(sessionWorkflowId({ agent: "parent", session }));
const peerWorkflow = (session: string) => peerEnv.client.workflow.getHandle(sessionWorkflowId({ agent: "receiver", session }));

function sessions(owners: Map<string, string>) {
  const members = new Map<string, SessionAuthContext[]>();
  return {
    create: ({ caller, sessionId, forwardedPrincipal }: SessionAccess) => {
      owners.set(sessionId, caller.principalId);
      if (forwardedPrincipal) members.set(sessionId, [forwardedPrincipal.current, forwardedPrincipal.initiator]);
    },
    canAccess: ({ caller, sessionId }: SessionAccess) => owners.get(sessionId) === caller.principalId ||
      members.get(sessionId)?.some((member) =>
        member.principalId === caller.principalId && member.attributes.tenant === caller.attributes.tenant) === true,
  };
}

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", randomBytes(32).toString("base64url"));
  const cli = temporalCliPath();
  const options = cli ? { server: { executable: { type: "existing-path" as const, path: cli } } } : undefined;
  [env, peerEnv] = await Promise.all([
    TestWorkflowEnvironment.createLocal(options),
    TestWorkflowEnvironment.createLocal({
      server: { ...options?.server, extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=75"] },
    }),
  ]);
  const receiver = createTeveRouteHandlers({
    client: peerEnv.client, agent: "receiver", taskQueue: "receiver-queue", basePath: "/receiver",
    auth, sessions: sessions(receivers),
    trustedForwarders: (forwarder: SessionAuthContext) => ["dispatcher", "another-dispatcher"].includes(forwarder.principalId),
    onMessage: ({ eve }) => {
      remotePrincipals.push(eve.caller);
      return { auth: eve.caller };
    },
  });
  remote = await serveChannels(async (request) => {
    const url = new URL(request.url);
    const body = request.method === "POST" ? JSON.parse((await request.clone().text()) || "{}") as Record<string, unknown> : undefined;
    observed.push({
      path: url.pathname, auth: request.headers.get("authorization"), attempt: request.headers.get("x-attempt"),
      offset: Number(url.searchParams.get("startIndex") ?? 0), body,
    });
    if (url.pathname.startsWith("/anonymous/")) {
      const target = new URL(request.url);
      target.pathname = target.pathname.slice("/anonymous".length);
      const response = await anonymousHandler(new Request(target, request));
      if (response?.ok && typeof body?.message === "string" && body.message.endsWith("say anonymous-receipt-lost")) {
        return new Response(null, { status: 502 });
      }
      return response;
    }
    if (url.pathname === "/legacy" + TEVE_CREATE_OPERATION_PATH) return new Response(null, { status: 404 });
    if (url.pathname === "/legacy/eve/v1/session" && body) {
      const { operationId: _ignored, ...legacyBody } = body;
      const response = await receiver.POST(new Request(url.origin + "/receiver/eve/v1/session", {
        method: "POST", headers: request.headers, body: JSON.stringify(legacyBody),
      }));
      expect(response.ok).toBe(true);
      return new Response(null, { status: 502 });
    }
    const response = await receiver[request.method === "POST" ? "POST" : "GET"](request);
    if (typeof body?.message === "string" && observed.filter((item) => item.body?.message === body.message).length === 1) {
      if (body.message.endsWith("say receipt-lost")) return new Response(callerToken, { status: 502 });
      if (body.message.endsWith("say receipt-unreadable")) return new Response("{", { status: 202 });
      if (body.message.endsWith("say admitted-before-restart") && heldAdmission) {
        heldAdmission.admitted();
        await heldAdmission.release;
      }
    }
    if (restartGate && url.pathname.endsWith("/stream") && response.ok && response.body) {
      const encoder = new TextEncoder();
      const original = response.body;
      const body = ReadableStream.from((async function* () {
        for await (const record of readNdjsonStream(original, { signal: request.signal })) {
          if (record.kind === "transport") yield encoder.encode(JSON.stringify(record.record) + "\n");
          if (record.kind !== "commit" && record.kind !== "progress") continue;
          const line = record.line;
          if ("facts" in line) {
            const consumed = (line.facts as { type: string; data: { turnId?: string } }[])
              .find(({ type }) => type === "delivery.consumed");
            if (consumed?.data.turnId !== undefined) {
              const usage = { type: "usage.recorded", data: { kind: "model", usage: resumedUsage } };
              yield encoder.encode(JSON.stringify({ ...line, facts: [
                ...line.facts, { ...usage, scope: { turnId: "unrelated-turn" } },
                { ...usage, scope: { turnId: consumed.data.turnId } },
              ] }) + "\n");
              continue;
            }
          }
          yield encoder.encode(JSON.stringify(line) + "\n");
        }
      })());
      return new Response(body, { status: response.status, headers: response.headers });
    }
    return response;
  }, 0, "127.0.0.1");
  root = mkdtempSync(path.join(import.meta.dirname, ".tmp-remote-agents-"));
  for (const slug of ["parent", "receiver", "anonymous"]) {
    const dir = path.join(root, "agents", slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock" };');
    writeFileSync(path.join(dir, "instructions.md"), "A test agent.");
  }
  const receiverTools = path.join(root, "agents", "receiver", "tools");
  mkdirSync(receiverTools);
  writeFileSync(path.join(receiverTools, "gate.ts"), `
    export default {
      description: "Review a draft.",
      inputSchema: { type: "object", properties: { draft: { type: "string" } }, required: ["draft"] },
      approval: { request: () => true, prompt: () => "Approve the draft?" },
      execute: ({ draft }) => draft,
    };
  `);
  const anonymousChannels = path.join(root, "agents", "anonymous", "channels");
  mkdirSync(anonymousChannels);
  writeFileSync(path.join(anonymousChannels, "eve.ts"), `
    import { none } from "@nautilusengineering/teve/channels/auth";
    import { eveChannel } from "@nautilusengineering/teve/channels/eve";
    export default eveChannel({ auth: none() });
  `);
  const toolDir = path.join(root, "agents", "parent", "tools");
  mkdirSync(toolDir);
  writeFileSync(path.join(toolDir, "foreground.ts"), `
    import { workflow } from "@nautilusengineering/teve/tools/workflow";
    export default workflow({ mode: "execute" });
  `);
  const subagents = path.join(root, "agents", "parent", "subagents");
  mkdirSync(subagents);
  for (const [name, token, forward] of [["consult", callerToken, true], ["denied", "bad-token", false], ["plain", callerToken, false], ["hidden", callerToken, false], ["anonymous", callerToken, false], ["legacy", callerToken, false]] as const) {
    writeFileSync(path.join(subagents, `${name}.ts`), `
      import { defineRemoteAgent } from "@nautilusengineering/teve";
      import { bearer } from "@nautilusengineering/teve/agents/auth";
      let request = 0;
      export default defineRemoteAgent({
        description: "Consult an expert",
        url: async () => ${JSON.stringify(urlOf(remote) + (name === "anonymous" || name === "legacy" ? `/${name}` : "/receiver"))},
        path: "/eve/v1/session",
        headers: () => ({ "x-attempt": String(++request), authorization: "overridden" }),
        auth: bearer(async () => ${JSON.stringify(token)}),
        forwardPrincipal: ${forward},
        tool: ${name !== "hidden"},
      });
    `);
  }
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  anonymousHandler = createChannelHandler({ registry, client: peerEnv.client, taskQueue: "receiver-queue", devAgent: "anonymous" });
  const receiverWorker = await createTeveWorker({
    root, registry, connection: peerEnv.nativeConnection, taskQueue: "receiver-queue", provider: remoteMock.provider,
  });
  workers[1] = receiverWorker;
  running[1] = receiverWorker.run();
  await startParentWorker();
  const parent = createTeveRouteHandlers({ client: env.client, agent: "parent", taskQueue: "parent-queue", auth, sessions: sessions(parents) });
  local = await serveChannels((request) => parent[request.method === "POST" ? "POST" : "GET"](request), 0, "127.0.0.1");
}, 60_000);

afterAll(async () => {
  for (const server of [local, remote]) server?.closeAllConnections();
  await Promise.all([local, remote].filter(Boolean).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  workers.forEach((worker) => { if (worker.getState() === "RUNNING") worker.shutdown(); });
  await Promise.allSettled(running);
  await Promise.all([env?.teardown(), peerEnv?.teardown()]);
  if (root) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function turn(message: string, sessionId?: string) {
  const response = await post(urlOf(local) + "/eve/v1/session" + (sessionId ? `/${sessionId}` : ""), { message, turnPolicy: "queue" });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ sessionId: string; deliveryId: string }>;
}

async function settled(sessionId: string, after = 0) {
  const client = new Client({ baseUrl: urlOf(local), auth: { bearer: "operator" } });
  const seen: string[] = [];
  try {
    for await (const line of client.sessions.attach(sessionId).stream({ startIndex: after, signal: AbortSignal.timeout(12_000) })) {
      seen.push(line.type);
      if (line.type === "call.settled") return line.data;
    }
  } catch (error) {
    throw new Error(`No result after offset ${after}. Observed ${seen.join(", ")}. Remote requests: ${observed.map(({ path, offset }) => `${path}:${offset}`).join(", ")}`, { cause: error });
  }
  throw new Error("Task stream ended without a result.");
}

test("uses Eve's remote definition shape and default path", () => {
  const url = () => "http://localhost:3001";
  expect(defineRemoteAgent({ url, description: "Consult" })).toEqual({
    kind: "remote", description: "Consult", url, path: "/eve/v1/session",
  });
});

test("uses authenticated HTTP, forwards identity explicitly and reuses the same session for follow-up", async () => {
  observed = [];
  const parent = await turn('call consult {"message":"say first"}');
  const result = await settled(parent.sessionId);
  expect(result).toMatchObject({ outcome: "completed", output: "first" });
  const history = await parentWorkflow(parent.sessionId).fetchHistory();
  const payloads = history.events?.flatMap((event) =>
    event.activityTaskScheduledEventAttributes?.input?.payloads ?? event.activityTaskCompletedEventAttributes?.result?.payloads ?? []);
  expect(payloads?.map(({ data }) => Buffer.from(data ?? []).toString()).join("\n")).not.toContain(callerToken);
  const remoteId = [...receivers.keys()].at(-1)!;
  expect(remotePrincipals.at(-1)).toMatchObject({ principalId: "operator", attributes: { "eve:forwarded-by": "dispatcher" } });
  expect(observed.find(({ body }) => body !== undefined)?.body).toMatchObject({
    forwardedPrincipal: { current: operator, initiator: operator },
    message: expect.stringContaining('You are the subagent "consult".'),
  });
  expect(observed.every((request) => request.auth === `Bearer ${callerToken}`)).toBe(true);
  expect(new Set(observed.map(({ attempt }) => attempt)).size).toBeGreaterThan(1);
  const client = new Client({ baseUrl: urlOf(local), auth: { bearer: "operator" } });
  const snapshot = await client.fetch(`/eve/v1/session/${parent.sessionId}/stream?follow=false`);
  const tail = Number(snapshot.headers.get("x-eve-stream-tail-index"));
  await snapshot.body?.cancel();
  const facts = history.events?.map((event) => event.activityTaskScheduledEventAttributes?.activityType?.name);
  expect(facts).toContain("waitRemoteChild");
  const taskId = await firstTask(parent.sessionId);
  await turn(`call consult {"message":"say second","taskId":"${taskId}"}`, parent.sessionId);
  expect(await settled(parent.sessionId, tail + 1)).toMatchObject({ outcome: "completed", output: "second" });
  expect(observed.filter(({ path, body }) => path === durablePath && body)).toHaveLength(1);
  expect(observed.find(({ path, body }) => path.endsWith(remoteId) && body)?.body).toMatchObject({
    idempotencyKey: expect.stringMatching(/^teve_/), forwardedPrincipal: { current: operator },
  });
  expect(observed.find(({ path, body }) => path.endsWith(remoteId) && body)?.body?.forwardedPrincipal).toEqual({ current: operator });
  const plain = await turn('call plain {"message":"say service"}');
  expect(await settled(plain.sessionId)).toMatchObject({ outcome: "completed", output: "service" });
  expect(remotePrincipals.at(-1)).toMatchObject({ principalId: "dispatcher" });
});

async function firstTask(id: string): Promise<string> {
  const response = await fetch(`${urlOf(local)}/eve/v1/session/${id}/stream?follow=false`, { headers: { authorization: "Bearer operator" } });
  for (const line of (await response.text()).trim().split("\n")) {
    const entry = JSON.parse(line) as { facts?: Array<{ type: string; data: { taskId: string } }> };
    const task = entry.facts?.find(({ type }) => type === "task.started");
    if (task) return task.data.taskId;
  }
  throw new Error("Missing task.");
}

test("rejects failed credentials and a forged principal without dispatching work", async () => {
  const before = remotePrincipals.length;
  const parent = await turn('call denied {"message":"say never"}');
  expect(await settled(parent.sessionId)).toMatchObject({ outcome: "failed", error: { message: expect.stringContaining("HTTP 401") } });
  const forged = await post(urlOf(remote) + "/receiver/eve/v1/session", {
    message: "say forged",
    forwardedPrincipal: { current: { ...operator, principalId: "impersonated" } },
  });
  expect(forged.status).toBe(403);
  expect(remotePrincipals).toHaveLength(before);
});


test("resumes from the persisted stream position when the calling worker restarts", async () => {
  observed = [];
  const gate = Promise.withResolvers<void>();
  restartGate = gate.promise;
  try {
    const parent = await turn('call plain {"message":"say resumed"}');
    const checkpoint = await vi.waitFor(async () => {
      const status = await parentWorkflow(parent.sessionId).describe();
      const pending = status.raw.pendingActivities?.find(({ activityType }) => activityType?.name === "waitRemoteChild");
      const data = pending?.heartbeatDetails?.payloads?.[0]?.data;
      expect(data).toBeDefined();
      const checkpoint = JSON.parse(Buffer.from(data!).toString()) as { sessionId: string; next: number; turnId: string; usage: typeof resumedUsage };
      expect(checkpoint.next).toBeGreaterThan(0);
      expect(checkpoint.turnId).toBeTruthy();
      expect(checkpoint.usage).toEqual(resumedUsage);
      return checkpoint;
    }, { timeout: 15_000, interval: 100 });
    workers[0]!.shutdown();
    await running[0];
    await startParentWorker();
    await vi.waitFor(() => {
      expect(observed).toContainEqual(expect.objectContaining({
        path: `/receiver/eve/v1/session/${checkpoint.sessionId}/stream`,
        offset: checkpoint.next,
      }));
    }, { timeout: 20_000, interval: 100 });
    gate.resolve();
    expect(await settled(parent.sessionId)).toMatchObject({ outcome: "completed", output: "resumed" });
    const history = await parentWorkflow(parent.sessionId).fetchHistory();
    const completions = history.events?.flatMap((event) =>
      event.activityTaskCompletedEventAttributes?.result?.payloads?.map(({ data }) =>
        JSON.parse(Buffer.from(data ?? []).toString())) ?? []);
    const remotePrompt = remoteMock.model.doStreamCalls.at(-1)!.prompt;
    expect(completions).toContainEqual(expect.objectContaining({
      outcome: { type: "reply", text: "resumed" },
      usage: {
        ...resumedUsage,
        inputTokens: resumedUsage.inputTokens + Math.ceil(JSON.stringify(remotePrompt).length / 4),
        outputTokens: resumedUsage.outputTokens + 1,
      },
    }));
    expect(observed.filter(({ path, body }) => path === durablePath && body)).toHaveLength(1);
  } finally {
    gate.resolve();
    restartGate = undefined;
  }
});

test("cancels the active remote turn and ends its session", async () => {
  observed = [];
  const parent = await turn('call plain {"message":"hang"}');
  const remoteId = await vi.waitFor(() => {
    const stream = observed.find(({ path }) => path.endsWith("/stream"));
    expect(stream).toBeDefined();
    return stream!.path.split("/").at(-2)!;
  }, { timeout: 10_000 });
  await vi.waitFor(async () => {
    const status = await peerWorkflow(remoteId).describe();
    expect(status.raw.pendingActivities?.some(({ activityType }) => activityType?.name === "invokeModelStreaming")).toBe(true);
  }, { timeout: 10_000 });
  const cancelled = await post(`${urlOf(local)}/eve/v1/session/${parent.sessionId}/cancel`, {});
  expect(cancelled.status).toBe(200);
  await vi.waitFor(async () => {
    expect(observed.map(({ path }) => path)).toContain(`/receiver/eve/v1/session/${remoteId}/cancel`);
    expect(observed.map(({ path }) => path)).toContain(`/receiver/eve/v1/session/${remoteId}/end`);
    expect((await peerWorkflow(remoteId).describe()).status.name).toBe("CANCELLED");
  }, { timeout: 12_000, interval: 100 });
});

test.each(["receipt-lost", "receipt-unreadable"])("retries %s against the same remote operation", async (message) => {
  observed = [];
  const before = receivers.size;
  const modelCalls = remoteMock.model.doStreamCalls.length;
  const parent = await turn(`call consult ${JSON.stringify({ message: `say ${message}` })}`);
  expect(await settled(parent.sessionId)).toMatchObject({ outcome: "completed", output: message });
  const attempts = observed.filter(({ body }) => typeof body?.message === "string" && body.message.endsWith(`say ${message}`));
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.body?.operationId).toEqual(expect.any(String));
  expect(attempts[1]?.body?.operationId).toBe(attempts[0]?.body?.operationId);
  expect(receivers.size).toBe(before + 1);
  expect(remoteMock.model.doStreamCalls).toHaveLength(modelCalls + 1);
});


test("calls a hidden remote from a workflow tool and returns its structured result", async () => {
  expect(registry.get("parent").manifest.tools.some(({ name }) => name === "hidden")).toBe(false);
  const program = {
    js: `const reply = await ctx.agent("hidden", {
      message: 'call eve__reply {"count":2}',
      outputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
    });
    return { incremented: reply.count + 1 };`,
  };
  const parent = await turn(`call foreground ${JSON.stringify(program)}`);
  const client = new Client({ baseUrl: urlOf(local), auth: { bearer: "operator" } });
  const output = [];
  for await (const event of client.sessions.attach(parent.sessionId).stream({ signal: AbortSignal.timeout(15_000) })) {
    if (event.type === "call.settled" && event.data.outcome === "completed") output.push(event.data.output);
    if (event.type === "turn.settled") break;
  }
  expect(output).toContainEqual({ count: 2 });
  expect(output).toContainEqual({ incremented: 3 });
});


test("retries on a new worker when the first POST was admitted before shutdown", async () => {
  observed = [];
  const admitted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  heldAdmission = { admitted: admitted.resolve, release: release.promise };
  const before = receivers.size;
  const calls = remoteMock.model.doStreamCalls.length;
  try {
    const parent = await turn('call plain {"message":"say admitted-before-restart"}');
    await admitted.promise;
    workers[0]!.shutdown();
    await running[0];
    await startParentWorker();
    expect(await settled(parent.sessionId)).toMatchObject({ outcome: "completed", output: "admitted-before-restart" });
    const attempts = observed.filter(({ path, body }) => path === durablePath && body);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.body?.operationId).toEqual(expect.any(String));
    expect(attempts[1]?.body?.operationId).toBe(attempts[0]?.body?.operationId);
    expect(receivers.size).toBe(before + 1);
    expect(remoteMock.model.doStreamCalls).toHaveLength(calls + 1);
  } finally {
    heldAdmission = undefined;
    release.resolve();
  }
});

test("isolates an operation by both the verified deployment and forwarded user, even after its session ends", async () => {
  const operationId = "teve_" + "c".repeat(64);
  const target = urlOf(remote) + durablePath;
  const scope = async (token: string) => {
    const response = await fetch(target, { headers: {
      authorization: `Bearer ${token}`, [TEVE_CREATE_OPERATION_ID]: operationId,
    } });
    expect(response.status).toBe(204);
    return response.headers.get(TEVE_CREATE_OPERATION_SCOPE)!;
  };
  const firstScope = await scope(callerToken);
  const secondScope = await scope("another-deployment");
  const forwarded = async (token: string, pin: string, principalId: string) => fetch(target, {
    method: "POST", headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json", [TEVE_CREATE_OPERATION_SCOPE]: pin,
    },
    body: JSON.stringify({ operationId, message: "say accepted", forwardedPrincipal: { current: { ...operator, principalId } } }),
  });
  const read = async (response: Response) => {
    expect(response.status).toBe(202);
    return response.json() as Promise<{ sessionId: string; deliveryId: string }>;
  };
  const one = await read(await forwarded(callerToken, firstScope, "one"));
  const two = await read(await forwarded(callerToken, firstScope, "two"));
  expect((await forwarded("another-deployment", firstScope, "one")).status).toBe(409);
  const three = await read(await forwarded("another-deployment", secondScope, "one"));
  expect(new Set([one.sessionId, two.sessionId, three.sessionId]).size).toBe(3);
  const handle = peerWorkflow(one.sessionId);
  const firstRun = (await handle.describe()).runId;
  await post(`${urlOf(remote)}/receiver/eve/v1/session/${one.sessionId}/end`, {}, callerToken);
  expect(await read(await forwarded(callerToken, firstScope, "one"))).toEqual(one);
  expect((await handle.describe()).runId).toBe(firstRun);
});

test("an anonymous receiver keeps an ambiguous ordinary create single-attempt", async () => {
  observed = [];
  const parent = await turn('call anonymous {"message":"say anonymous-receipt-lost"}');
  expect(await settled(parent.sessionId)).toMatchObject({ outcome: "failed", error: { message: expect.stringContaining("outcome is unknown") } });
  const attempts = observed.filter(({ path, body }) => path === "/anonymous/eve/v1/session" && body);
  expect(attempts.map(({ body }) => body?.operationId)).toEqual([expect.any(String), undefined]);
});

test("an older receiver that ignores operationId gets one create after an ambiguous response", async () => {
  observed = [];
  const before = receivers.size;
  const parent = await turn('call legacy {"message":"say legacy-receipt-lost"}');
  expect(await settled(parent.sessionId)).toMatchObject({ outcome: "failed", error: { message: expect.stringContaining("outcome is unknown") } });
  const attempts = observed.filter(({ path, body }) => path === "/legacy/eve/v1/session" && body);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]?.body?.operationId).toEqual(expect.any(String));
  expect(receivers.size).toBe(before + 1);
});


async function newForwardedSession(message: string, operationId?: string) {
  const base = urlOf(remote) + "/receiver";
  const response = await post(base + "/eve/v1/session", {
    message, operationId, forwardedPrincipal: { current: operator, initiator: operator },
  }, callerToken);
  expect(response.status).toBe(operationId === undefined ? 200 : 202);
  const id = response.headers.get("x-eve-session-id")!;
  expect(id).toBeTruthy();
  return { base, id, url: base + "/eve/v1/session/" + id };
}

test.each([undefined, "forwarded-owner-op"])("binds follow-ups and controls to the forwarded session members (%s)", async (operationId) => {
  const session = await newForwardedSession("say opening", operationId);
  expect((await post(session.url, { message: "say cross-tenant", forwardedPrincipal: { current: otherUser } }, callerToken)).status).toBe(409);
  expect((await post(session.url, { message: "say same ID in another tenant", forwardedPrincipal: {
    current: { ...operator, attributes: otherUser.attributes },
  } }, callerToken)).status).toBe(409);
  expect((await post(session.url, { message: "say without a user" }, callerToken)).status).toBe(409);
  expect((await post(session.url, { message: "say same user", forwardedPrincipal: { current: operator } }, callerToken)).status).toBe(200);
  expect((await post(session.url, { message: "say same user directly" })).status).toBe(200);
  expect((await post(session.url, { message: "say different user directly" }, "other-user")).status).toBe(409);
  for (const [token, expected] of [[callerToken, 200], ["operator", 200], ["other-user", 409]] as const) {
    const response = await fetch(session.url + "/stream?follow=false", { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(expected);
    await response.body?.cancel();
    expect((await post(session.url + "/cancel", { turnId: null }, token)).status).toBe(expected);
  }
});

test.each(["forwarded", "direct"])("an approval answer uses the requester as the responder (%s)", async (method) => {
  const { base, id, url } = await newForwardedSession('call gate {"draft":"release"}');
  const client = new Client({ baseUrl: base, auth: { bearer: callerToken } });
  let interactionId: string | undefined;
  for await (const event of client.sessions.attach(id).stream({ signal: AbortSignal.timeout(12_000) })) {
    if (event.type === "interaction.opened" && event.data.request.kind === "approval") {
      interactionId = event.data.interactionId;
      break;
    }
  }
  expect(interactionId).toBeTruthy();
  const body = { answers: [{ interactionId, optionId: "deny" }] };
  expect((await post(url, { ...body, forwardedPrincipal: { current: otherUser } }, callerToken)).status).toBe(409);
  expect((await post(url, body, "other-user")).status).toBe(409);
  expect((await post(url, body, callerToken)).status).toBe(409);
  expect((await post(url, { ...body, forwardedPrincipal: { current: operator } }, callerToken)).status).toBe(200);
});


test("keeps the forwarded owner binding when the receiver continues as new", async () => {
  const { base, id, url } = await newForwardedSession("say begin rotation");
  const handle = peerWorkflow(id);
  const firstRun = (await handle.describe()).runId;
  const session = new Client({ baseUrl: base, auth: { bearer: "operator" } }).sessions.attach(id);
  for (let i = 0; i < 8 && (await handle.describe()).runId === firstRun; i++) {
    await (await session.send(`say rotation check ${i}`)).result();
  }
  await vi.waitFor(async () => { expect((await handle.describe()).runId).not.toBe(firstRun); });
  expect((await post(url, { message: "say incorrect requester", forwardedPrincipal: { current: otherUser } }, callerToken)).status).toBe(409);
  expect((await post(url, { message: "say original requester", forwardedPrincipal: { current: operator } }, callerToken)).status).toBe(200);
});
