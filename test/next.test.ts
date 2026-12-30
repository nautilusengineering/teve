import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createTeveRouteHandlers, type SessionAccess, type TeveRouteOptions } from "@nautilusengineering/teve/next";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { afterEach, expect, test, vi } from "vitest";
import { sessionWorkflowId } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { createToolClaim } from "../src/http-client.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

afterEach(() => { vi.restoreAllMocks(); });

const origin = "https://app.example";
const basePath = "/api/support";
const url = origin + basePath + "/eve/v1/session";
const auth = (request: Request) => {
  const principalId = request.headers.get("authorization");
  return principalId && principalId !== "unsigned"
    ? { authenticator: "test", principalId, principalType: "user", attributes: { team: request.headers.get("team") ?? "a" } }
    : null;
};

function handlers(options: Partial<TeveRouteOptions> = {}) {
  const owners = new Map<string, string>();
  const owner = ({ caller }: SessionAccess) => JSON.stringify([caller.principalId, caller.attributes.team]);
  return createTeveRouteHandlers({
    agent: "waiter", basePath, auth,
    client: () => { throw new Error("Unexpected connection"); },
    sessions: {
      create(access) { owners.set(access.sessionId, owner(access)); },
      canAccess(access) { return owners.get(access.sessionId) === owner(access); },
    },
    ...options,
  });
}

const request = (suffix: string, body?: unknown, user = "owner", team = "a") =>
  new Request(url + suffix, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: user, team, "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

test("the packaged Next.js handler loads without a worker runtime or agent loader", () => {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier.startsWith("@temporalio/worker") || specifier.startsWith("@temporalio/core-bridge") ||
            specifier === "./loader.js" || specifier === "../loader.js") throw new Error(specifier);
        return next(specifier, context);
      },
    });
    const { createTeveRouteHandlers } = await import("@nautilusengineering/teve/next");
    if (typeof createTeveRouteHandlers !== "function") throw new Error("Missing Next.js entry");
  `]);
});

test("the app owns routing, authentication and existing session access before any Temporal call", async () => {
  const client = vi.fn(() => { throw new Error("private connection error"); });
  const { GET, HEAD, POST } = handlers({ client });
  const health = origin + basePath + "/eve/v1/health";
  expect((await GET(new Request(health))).status).toBe(200);
  expect((await HEAD(new Request(health, { method: "HEAD" }))).body).toBeNull();
  expect((await GET(new Request(origin + "/eve/v1/health"))).status).toBe(404);
  expect((await GET(request("/unknown/extra"))).status).toBe(404);
  expect((await POST(request("", {}, "unsigned"))).status).toBe(401);
  const crossOrigin = request("", {});
  crossOrigin.headers.set("origin", "https://elsewhere.example");
  expect((await POST(crossOrigin)).status).toBe(403);
  const id = "/eve-" + randomUUID();
  for (const suffix of ["/stream", "/interactions", "/descendants/stream", "/subagents/call/child/stream"]) {
    expect((await GET(request(id + suffix))).status).toBe(409);
  }
  for (const suffix of ["", "/cancel", "/end", "/reset", "/clear", "/compact", "/interactions/i/claim", "/interactions/i/result"]) {
    expect((await POST(request(id + suffix, {}))).status).toBe(409);
  }
  expect(client).not.toHaveBeenCalled();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = await POST(request("", {}));
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain("private");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
});

test("requires identified callers and explicit session rules even at the default mount", async () => {
  const client = vi.fn(() => { throw new Error("Unexpected connection"); });
  expect(() => handlers({ basePath: "https://elsewhere.test" })).toThrow("basePath");
  expect(() => handlers({ sessions: undefined })).toThrow("sessions.canAccess");
  const { POST } = handlers({
    basePath: "", client,
    auth: () => ({ authenticator: "none", principalType: "anonymous", principalId: "anonymous", attributes: {} }),
  });
  expect((await POST(new Request(origin + "/eve/v1/session", { method: "POST" }))).status).toBe(401);
  expect(client).not.toHaveBeenCalled();
});

test("registration and body validation finish before a workflow can start", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const start = vi.fn();
  const create = vi.fn(async () => { throw new Error("private db failure"); });
  const { POST } = handlers({
    client: { workflow: { start, startUpdateWithStart: start } } as never,
    sessions: { create, canAccess: () => false },
  });
  expect((await POST(request("", { message: 5 }))).status).toBe(400);
  expect((await POST(request("", { clientTools: [], message: "hello" }))).status).toBe(403);
  expect((await POST(request("", { message: "a".repeat(2 * 1024 * 1024) }))).status).toBe(413);
  expect(create).not.toHaveBeenCalled();
  const response = await POST(request("", { message: "hi" }));
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("private");
  expect(create).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
});

test("Next.js handlers run the Eve protocol through a separately polling worker", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture();
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  try {
    writeFileSync(path.join(root, "agents/waiter/tools/gate.ts"), `
      export default {
        description: "Review a draft",
        inputSchema: { type: "object" },
        approval: { request: () => true },
        execute: (_, ctx) => ({ approvedBy: ctx.approval.responder.principalId }),
      };
    `);
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const taskQueue = "next-" + randomUUID();
    const worker = await createTeveWorker({
      root, registry, connection: env.nativeConnection, taskQueue, provider: createMockProvider().provider,
    });
    const { POST, GET } = handlers({ client: async () => env.client, taskQueue, allowClientTools: true });
    await worker.runUntil(async () => {
      const created = await POST(request("", {}));
      expect(created.status).toBe(200);
      const id = created.headers.get("x-eve-session-id")!;
      const workflowId = sessionWorkflowId({ agent: "waiter", session: id });
      const session = "/" + id;
      const send = (body: unknown) => POST(request(session, body));
      const pending = async () => {
        const response = await GET(request(session + "/interactions"));
        const result = await response.json() as { interactions: { interactionId: string; toolName: string }[] };
        return result.interactions;
      };
      const stream = await GET(request(session + "/stream"));
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("session.started");
      await reader.cancel();
      const abort = new AbortController();
      const watching = await GET(new Request(request(session + "/stream"), { signal: abort.signal }));
      abort.abort();
      const stopped = await watching.text();
      expect(stopped).not.toContain("session.ended");
      const sent = await send({ message: "call gate {}", idempotencyKey: "review" });
      expect(sent.status).toBe(200);
      await expect.poll(pending, { timeout: 12000 }).toMatchObject([{ toolName: "gate" }]);
      const [approval] = await pending();
      const answer = { answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] };
      expect((await POST(request(session, answer, "owner", "b"))).status).toBe(409);
      expect((await GET(request(session + "/stream", undefined, "someone-else"))).status).toBe(409);
      expect((await send(answer)).status).toBe(200);
      await waitForSessionEvent(env.client, workflowId, event => event.type === "turn.end");
      const replay = await GET(request(session + "/stream?follow=false&startIndex=1"));
      expect(replay.headers.get("x-eve-stream-format")).toBe("ndjson");
      const text = await replay.text();
      expect(text).not.toContain("session.started");
      expect(text).toContain('"approvedBy":"owner"');
      expect((await send({
        message: "call choose {}",
        clientTools: [{ name: "choose", description: "Choose", inputSchema: { type: "object" }, outputSchema: { type: "string" } }],
      })).status).toBe(200);
      await expect.poll(pending, { timeout: 12000 }).toMatchObject([{ toolName: "choose" }]);
      const interaction = session + "/interactions/" + (await pending())[0]!.interactionId;
      const claim = createToolClaim();
      expect((await POST(request(interaction + "/claim", { claim }))).status).toBe(200);
      expect((await POST(request(interaction + "/result", { claim, output: "yes" }, "owner", "b"))).status).toBe(409);
      expect((await POST(request(interaction + "/result", { claim, output: "yes" }))).status).toBe(200);
      expect(await pending()).toEqual([]);
      expect((await POST(request(session + "/end", {}))).status).toBe(200);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
    await env.teardown();
  }
});
