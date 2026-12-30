import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { expect, test, vi } from "vitest";
import { sessionOperations, withSessionHost } from "../src/channels/session.js";
import { attachRouteSessionCreator, type RouteHandlerArgs, turnPolicyInput } from "../src/channels/shims/channel.js";
import { temporalCliPath } from "../src/connect.js";
import { DEFAULT_TASK_QUEUE } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";
import { defaultEveAuth, eveChannel } from "../src/channels/eve.js";
import { createToolClaim } from "../src/http-client.js";
import { TooManyRequestsError } from "../src/vendor/eve/public/channels/auth.js";

function createRoute(channel: ReturnType<typeof eveChannel>) {
  const route = channel.routes.find((candidate) => candidate.method === "POST" && candidate.path === "/eve/v1/session");
  if (route === undefined) throw new Error("The channel has no route that creates a session.");
  return route;
}

const post = () => new Request("http://127.0.0.1/eve/v1/session", { method: "POST" });

test("an auth function refuses a request with the status of the HttpError that it throws", async () => {
  const channel = eveChannel({
    auth: () => {
      throw new TooManyRequestsError({ retryAfter: 60 });
    },
  });
  const refused = await createRoute(channel).handler(post(), {} as never);
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("60");
  expect(await refused.json()).toEqual({ ok: false, code: "rate_limited", error: "Too many requests. Try again later." });
});

test("an auth function's other error does not send the response that it carries to the caller", async () => {
  const upstream = Object.assign(new Error("The token service failed."), {
    response: new Response("the token service's own answer", { status: 502 }),
  });
  const channel = eveChannel({
    auth: () => {
      throw upstream;
    },
  });
  await expect(createRoute(channel).handler(post(), {} as never)).rejects.toBe(upstream);
});

test("operationId rejects anonymous callers and malformed keys before dispatch", async () => {
  const create = vi.fn(async () => ({ sessionId: "eve-stub" }));
  const args = attachRouteSessionCreator({} as RouteHandlerArgs, create);
  const post = (operationId: unknown) => new Request("http://localhost/eve/v1/session", {
    method: "POST", body: JSON.stringify({ operationId }),
  });
  const anon = { authenticator: "none", principalId: "anonymous", principalType: "anonymous", attributes: {} };
  const user = { ...anon, authenticator: "test", principalId: "verified", principalType: "user" };
  const anonymous = await createRoute(eveChannel({ auth: () => anon })).handler(post("retry"), args);
  expect(anonymous.status).toBe(400);
  expect(await anonymous.json()).toEqual({ ok: false, error: "operationId requires an authenticated principal." });
  for (const invalid of ["", null, 123]) {
    const response = await createRoute(eveChannel({ auth: () => user })).handler(post(invalid), args);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: "Expected 'operationId' to be a non-empty string." });
  }
  expect(create).not.toHaveBeenCalled();
});

test("onMessage sees the verified caller and may override or drop context before dispatch", async () => {
  const caller = { authenticator: "app", principalId: "verified", principalType: "user", attributes: {} };
  const channel = eveChannel({
    auth: () => caller,
    onMessage(ctx, message) {
      expect(ctx.eve.caller).toEqual(caller);
      expect(ctx.eve.clientContext).toEqual({ requested: "draft" });
      if (message === "reject") throw new TooManyRequestsError({ retryAfter: 10 });
      return { auth: defaultEveAuth(ctx), clientContext: message === "omit" ? [] : { trusted: true } };
    },
  });
  const captured: unknown[] = [];
  const route = createRoute(channel);
  const args = attachRouteSessionCreator({} as RouteHandlerArgs, async (input) => {
    captured.push(input);
    return { sessionId: "eve-test" };
  });
  for (const message of ["replace", "omit", "reject"]) {
    const req = new Request("http://localhost/eve/v1/session", {
      method: "POST", body: JSON.stringify({ message, clientContext: { requested: "draft" } }),
    });
    const host = { agent: "test", channel: "eve", taskQueue: DEFAULT_TASK_QUEUE, client: {} as never };
    const response = await withSessionHost(host, () => route.handler(req, args));
    expect(response.status).toBe(message === "reject" ? 429 : 200);
  }
  expect(captured).toHaveLength(2);
  expect(captured[0]).toMatchObject({ auth: caller, input: { ephemeralContext: ['{"trusted":true}'] } });
  expect(captured[1]).not.toHaveProperty("input.ephemeralContext");
});

test("only onMessage can let a message retain the turn's caller", async () => {
  const caller = { authenticator: "app", principalId: "verified", principalType: "user", attributes: {} };
  const retain = { mode: "steer", principal: "retain" } as const;
  const route = createRoute(eveChannel({
    auth: () => caller,
    onMessage: (ctx, message) => ({ auth: defaultEveAuth(ctx), ...(message === "trusted" && { turnPolicy: retain }) }),
  }));
  const captured: unknown[] = [];
  const args = attachRouteSessionCreator({} as RouteHandlerArgs, async (input) => {
    captured.push(input.input?.turnPolicy);
    return { sessionId: "eve-test" };
  });
  const host = { agent: "test", channel: "eve", taskQueue: DEFAULT_TASK_QUEUE, client: {} as never };
  for (const message of ["trusted", "untrusted"]) {
    const request = new Request("http://localhost/eve/v1/session", { method: "POST", body: JSON.stringify({ message, turnPolicy: retain }) });
    expect((await withSessionHost(host, () => route.handler(request, args))).status).toBe(200);
  }
  expect(captured).toEqual([retain, undefined]);
  expect(turnPolicyInput(retain)).toEqual({ turnPolicy: "steer", retainTurnCaller: true });
  expect(turnPolicyInput({ mode: "steer" })).toEqual({ turnPolicy: "steer" });
});

test("HTTP approval and turn controls use verified issuer and responder identities", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture();
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  try {
    const tools = path.join(root, "agents/waiter/tools");
    const source = `
      export default {
        description: "Gate an action",
        inputSchema: { type: "object" },
        approval: { request: () => true },
        execute: (_, ctx) => ({ requester: ctx.session.auth.current.principalId, reviewer: ctx.approval.responder.principalId }),
      };
    `;
    writeFileSync(path.join(tools, "gate.ts"), source);
    writeFileSync(path.join(tools, "delegate.ts"), source.replace(
      "request: () => true", 'request: () => true, response: ({ response }) => response.principal.principalId === "reviewer" ? { status: "allowed" } : { status: "rejected", reason: "Reviewer only." }',
    ));
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, provider: createMockProvider().provider,
    });
    const host = { agent: "waiter", channel: "eve", client: environment.client, taskQueue: DEFAULT_TASK_QUEUE, protectedInteractions: true };
    const operations = sessionOperations(host);
    const channel = eveChannel({
      allowClientTools: true,
      auth: (request) => {
        const token = request.headers.get("authorization");
        if (token === "anonymous") return { authenticator: "none", principalId: "anonymous", principalType: "anonymous", attributes: {} };
        const principalId = token === "reviewer" ? "reviewer" : "requester";
        return { authenticator: "test", issuer: token === "wrong-issuer" ? "other" : "expected", principalType: "user", principalId, attributes: {} };
      },
    });
    const call = (method: "GET" | "POST", suffix: string, data?: unknown, token = "requester", sessionId?: string) => {
      const interactionId = /^\/interactions\/([^/]+)\/(?:claim|result)$/.exec(suffix)?.[1];
      const pattern = "/eve/v1/session" + (sessionId === undefined ? "" : "/:sessionId") +
        (interactionId === undefined ? suffix : suffix.replace(interactionId, ":interactionId"));
      const request = new Request("http://localhost/eve/v1/session" + (sessionId === undefined ? "" : "/" + sessionId) + suffix, {
        method, headers: { authorization: token }, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const args = attachRouteSessionCreator({
        attachSession: operations.attachSession, params: { sessionId, interactionId },
      } as unknown as RouteHandlerArgs, operations.createSession);
      const match = channel.routes.find((route) => route.path === pattern && route.method === method);
      if (!match) throw new Error(`No route for ${method} ${pattern}`);
      return withSessionHost(host, () => match.handler(request, args));
    };
    await worker.runUntil(async () => {
      const open = async (tool: string, token = "requester") => {
        const created = await call("POST", "", { message: `call ${tool} {}` }, token);
        expect(created.status).toBe(200);
        const { sessionId } = await created.json() as { sessionId: string };
        await waitForSessionEvent(environment.client, operations.workflowIdOf(sessionId), (event) => event.type === "turn.paused");
        const result = await call("GET", "/interactions", undefined, token, sessionId);
        expect(result.status).toBe(200);
        const { interactions } = await result.json() as { interactions: { interactionId: string }[] };
        expect(interactions).toHaveLength(1);
        return { sessionId, interactionId: interactions[0]!.interactionId };
      };
      const first = await open("gate");
      const payload = { answers: [{ interactionId: first.interactionId, optionId: "approve" }], idempotencyKey: "review" };
      expect((await call("POST", "", { ...payload, auth: { principalId: "requester", issuer: "expected" } }, "wrong-issuer", first.sessionId)).status).toBe(403);
      expect((await call("POST", "/cancel", { turnId: "turn_0" }, "wrong-issuer", first.sessionId)).status).toBe(403);
      expect((await call("POST", "/clear", {}, "wrong-issuer", first.sessionId)).status).toBe(403);
      expect((await call("POST", "/compact", { auth: { issuer: "expected" } }, "wrong-issuer", first.sessionId)).status).toBe(403);
      expect((await call("POST", "/cancel", { turnId: "turn_1" }, "requester", first.sessionId)).status).toBe(200);
      expect((await call("POST", "", payload, "requester", first.sessionId)).status).toBe(200);
      expect((await call("POST", "", payload, "wrong-issuer", first.sessionId)).status).toBe(409);

      const second = await open("delegate");
      const answers = { answers: [{ interactionId: second.interactionId, optionId: "approve" }] };
      expect((await call("POST", "", answers, "requester", second.sessionId)).status).toBe(403);
      expect((await call("POST", "", { message: "My next turn." }, "reviewer", second.sessionId)).status).toBe(200);
      expect((await call("POST", "", answers, "reviewer", second.sessionId)).status).toBe(200);
      await waitForSessionEvent(environment.client, operations.workflowIdOf(second.sessionId), (event) => {
        if (event.type !== "call.settled" || event.outcome !== "completed") return false;
        expect(event).toMatchObject({ output: { requester: "requester", reviewer: "reviewer" } });
        return true;
      });

      const clientTools = [{
        name: "client_answer", description: "Get a value from the client.",
        inputSchema: { type: "object" }, outputSchema: { type: "string" },
      }];
      const declaration = { message: "call client_answer {}", clientTools };
      expect((await call("POST", "", { ...declaration, auth: { principalId: "requester" } }, "anonymous")).status).toBe(403);
      const created = await call("POST", "", declaration);
      expect(created.status).toBe(200);
      const clientSession = (await created.json() as { sessionId: string }).sessionId;
      const clientPending = async (token = "requester") => {
        const response = await call("GET", "/interactions", undefined, token, clientSession);
        return (await response.json() as { interactions: { interactionId: string }[] }).interactions;
      };
      await waitForSessionEvent(environment.client, operations.workflowIdOf(clientSession), (event) => event.type === "turn.paused");
      const pending = await clientPending();
      expect(pending).toHaveLength(1);
      const clientId = pending[0]!.interactionId;
      expect(await clientPending("wrong-issuer")).toEqual([]);
      const endpoint = `/interactions/${clientId}`;
      const claim = createToolClaim();
      expect((await call("POST", endpoint + "/claim", { claim }, "wrong-issuer", clientSession)).status).toBe(403);
      expect((await call("POST", endpoint + "/claim", { claim }, "requester", clientSession)).status).toBe(200);
      expect((await call("POST", endpoint + "/result", { claim, output: "forged" }, "reviewer", clientSession)).status).toBe(403);
      expect((await call("POST", endpoint + "/result", { claim, output: "accepted" }, "requester", clientSession)).status).toBe(200);

      const anonymous = await call("POST", "", { message: "call gate {}" }, "anonymous");
      const { sessionId } = await anonymous.json() as { sessionId: string };
      await waitForSessionEvent(environment.client, operations.workflowIdOf(sessionId), (event) => {
        if (event.type !== "call.settled") return false;
        expect(event).toMatchObject({ outcome: "rejected", error: { code: "APPROVAL_UNAVAILABLE" } });
        return true;
      });
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
});
