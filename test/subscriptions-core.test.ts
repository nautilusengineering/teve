import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { Client } from "@temporalio/client";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createChannelHandler } from "../src/channels/host.js";
import { serveChannels } from "../src/channels/server.js";
import {
  createGitHubCiChannel,
  describeGitHubCiEvent,
  githubCiSubscriptions,
  verifyGitHubWebhookSignature,
} from "../src/channels/public.js";
import { channelDefinition, type RouteHandlerArgs, type SessionAuthContext } from "../src/channels/shims/channel.js";
import type { AgentRegistry } from "../src/loader.js";
import {
  checkEventInput, closestEventsHint, frameUntrustedSubscriptionMessage, readEventCatalog, subscriptionEventSignature,
} from "../src/subscriptions/events.js";
import {
  canonicalJson, channelEventKey, decodeWatchId, deliveryIdempotencyKey, encodeWatchId, heldByCaller,
  ownerScopeKey, subscriptionRouteWorkflowId,
} from "../src/subscriptions/keys.js";
import { EMIT_EVENT_UPDATE, SubscriptionCapacityError } from "../src/subscriptions/types.js";

const signed = (secret: string, payload: string) => `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
const operation = (payload: unknown) => Buffer.from(JSON.stringify(payload)).toString("base64url");

describe("subscription identity", () => {
  test("canonicalizes JSON and hashes event scopes and tenant routes deterministically", () => {
    const a = { nested: [{ z: 1, a: [true, null] }], repo: "teve" };
    const b = { repo: "teve", nested: [{ a: [true, null], z: 1 }] };
    expect(canonicalJson(a)).toBe('{"nested":[{"a":[true,null],"z":1}],"repo":"teve"}');
    const key = channelEventKey("check_suite.completed", a);
    expect(channelEventKey("check_suite.completed", b)).toBe(key);
    expect(channelEventKey("check_suite.requested", b)).not.toBe(key);
    expect(channelEventKey("check_suite.completed", { ...a, repo: "eve" })).not.toBe(key);
    const params = { channelName: "github", key, agent: "agent:/name" };
    const route = subscriptionRouteWorkflowId(params);
    expect(route).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(subscriptionRouteWorkflowId({ ...params })).toBe(route);
    const tenantRoute = (tenant: string) =>
      subscriptionRouteWorkflowId({ ...params, key: channelEventKey("check_suite.completed", { ...a, tenant }) });
    expect(tenantRoute("org-a")).not.toBe(tenantRoute("org-b"));
  });

  test("decodes versioned watch IDs and rejects malformed, padded, unknown, or oversized input", () => {
    const routeWorkflowId = subscriptionRouteWorkflowId({ agent: "agent", channelName: "github", key: "key" });
    const parts = { routeWorkflowId, bindingId: "binding-1", generation: "generation-1" };
    const watch = encodeWatchId(parts);
    expect(watch).toMatch(/^[\w-]+$/);
    expect(decodeWatchId(watch)).toEqual(parts);
    expect(decodeWatchId(operation([1, routeWorkflowId, "binding-1", "generation-1"]))).toEqual(parts);
    for (const malformed of [
      "", "!", "a".repeat(513), Buffer.from("not JSON").toString("base64url"), `${watch}=`,
      operation([2, routeWorkflowId, "binding-1", "generation-1"]),
      operation([1, "arbitrary-workflow-id", "binding-1", "generation-1"]),
      operation([1, routeWorkflowId, "binding-1", null]),
      operation([1, routeWorkflowId, "binding-1", "generation-1", "extra"]),
    ]) {
      expect(decodeWatchId(malformed)).toBeUndefined();
    }
    expect(deliveryIdempotencyKey(watch, "occurrence")).toBe(deliveryIdempotencyKey(watch, "occurrence"));
    expect(deliveryIdempotencyKey(watch, "occurrence")).not.toBe(deliveryIdempotencyKey(watch, "other"));
  });

  test("enforces the full authenticated identity and confines anonymous ownership to one lineage", () => {
    const auth: SessionAuthContext = {
      authenticator: "test", principalType: "user", principalId: "person",
      issuer: "issuer", subject: "subject",
      attributes: { tenant: "tenant-a", roles: ["member", "viewer"] },
    };
    const lineage = { sessionId: "session-a", firstExecutionRunId: "run-a" };
    const binding = { ...lineage, ownerScope: ownerScopeKey(auth), anonymous: false };
    const caller = {
      auth: { ...auth, attributes: { roles: ["viewer", "member"], tenant: "tenant-a" } },
      sessionId: "session-b", firstExecutionRunId: "run-b",
    };
    expect(heldByCaller(binding, caller)).toBe(true);
    expect(heldByCaller(binding, { ...caller, auth: { ...auth, attributes: { ...auth.attributes, tenant: "tenant-b" } } })).toBe(false);
    expect(heldByCaller(binding, { ...caller, auth: { ...auth, principalId: "another-person" } })).toBe(false);
    expect(heldByCaller(binding, { ...caller, auth: { ...auth, authenticator: "other" } })).toBe(false);
    expect(heldByCaller(binding, { ...caller, auth: { ...auth, issuer: "other" } })).toBe(false);
    expect(heldByCaller(binding, { ...caller, auth: { ...auth, subject: "other" } })).toBe(false);
    expect(heldByCaller(binding, { ...lineage, auth: null })).toBe(false);
    for (const anonymousAuth of [null, { ...auth, principalType: "anonymous" }]) {
      const anonymous = { ...lineage, ownerScope: ownerScopeKey(anonymousAuth), anonymous: true };
      expect(heldByCaller(anonymous, { ...lineage, auth: anonymousAuth })).toBe(true);
      expect(heldByCaller(anonymous, { ...lineage, auth: anonymousAuth, sessionId: "session-b" })).toBe(false);
      expect(heldByCaller(anonymous, { ...lineage, auth: anonymousAuth, firstExecutionRunId: "run-b" })).toBe(false);
      expect(heldByCaller(anonymous, { ...lineage, auth })).toBe(false);
    }
    expect(ownerScopeKey(null)).not.toBe(ownerScopeKey({ ...auth, principalType: "anonymous" }));
  });
});

describe("channel event catalog", () => {
  const event = {
    name: "job.completed",
    description: "A queued job completed.",
    inputSchema: z.strictObject({ queue: z.string().toLowerCase(), name: z.string().optional() }),
  };

  test("supports static and resolved catalogs, validates normalized input, and formats hints and signatures", async () => {
    await expect(readEventCatalog([event])).resolves.toEqual([event]);
    await expect(readEventCatalog(async () => [event])).resolves.toEqual([event]);
    await expect(checkEventInput(event, { queue: "CI", name: undefined })).resolves.toEqual({ queue: "ci" });
    await expect(checkEventInput(event, { queue: false })).rejects.toThrow(/job.completed/);
    expect(closestEventsHint("job.completd", [event])).toContain(event.name);
    expect(closestEventsHint("", [event])).toBe("");
    expect(subscriptionEventSignature("jobs", event)).toMatch(/teve__subscribe.*source: "jobs".*event: "job.completed".*queue: string/);
  });

  test("validates plain JSON Schema and rejects undeclared fields", async () => {
    const plain = {
      ...event, inputSchema: { type: "object", required: ["queue"], additionalProperties: false, properties: { queue: { type: "string", minLength: 2 } } },
    };
    await expect(checkEventInput(plain, { queue: "ci" })).resolves.toEqual({ queue: "ci" });
    await expect(checkEventInput(plain, { queue: "c" })).rejects.toThrow(/at least 2 characters/);
    await expect(checkEventInput(plain, { queue: "ci", other: true })).rejects.toThrow(/not a known field/);
  });

  test("preserves JSON keys that would otherwise change or disappear from the scope", async () => {
    const plain = { ...event, inputSchema: { type: "object" } };
    const original = JSON.parse('{"__proto__":{"tenant":"one"}}');
    const validated = await checkEventInput(plain, original);
    expect(Object.getPrototypeOf(validated)).toBe(Object.prototype);
    expect(Object.hasOwn(validated, "__proto__")).toBe(true);
    expect(channelEventKey(event.name, validated)).toBe(channelEventKey(event.name, original));
    expect(channelEventKey(event.name, validated)).not.toBe(channelEventKey(event.name, {}));
  });

  test("prefixes all event text lines as untrusted data", () => {
    const message = frameUntrustedSubscriptionMessage({
      channelName: "jobs", eventName: "job.completed", occurrenceId: "abc\n123", text: "work\r\nnext\u2028last",
    });
    expect(message).toContain('"abc\\n123"');
    expect(message).toContain("untrusted external data");
    expect(message).toContain("> work\n> next\n> last");
  });
});

describe("GitHub CI subscriptions", () => {
  const onSubscribe = vi.fn();
  const channel = createGitHubCiChannel({ webhookSecret: "a secret", onSubscribe });
  const [route] = channel.routes;
  const payload = JSON.stringify({
    action: "completed",
    repository: { full_name: "Acme/TEVE" },
    workflow_run: {
      name: "CI", conclusion: "success", head_branch: "main", head_sha: "a1",
      pull_requests: [{ number: 7 }, { number: 7 }],
    },
  });
  const request = (signature = signed("a secret", payload)) => new Request("http://localhost/github/webhooks", {
    body: payload, method: "POST",
    headers: { "X-Hub-Signature-256": signature, "X-GitHub-Event": "workflow_run", "X-GitHub-Delivery": "delivery-id" },
  });

  test("verifies the HMAC over the exact request bytes", () => {
    const body = '{"s":"résumé"}';
    const signature = signed("a secret", body);
    expect(verifyGitHubWebhookSignature("a secret", Buffer.from(body), signature)).toBe(true);
    expect(verifyGitHubWebhookSignature("a secret", body + "\n", signature)).toBe(false);
    expect(verifyGitHubWebhookSignature("another secret", body, signature)).toBe(false);
    expect(verifyGitHubWebhookSignature("a secret", body, null)).toBe(false);
    expect(verifyGitHubWebhookSignature("a secret", body, "sha256=deadbeef")).toBe(false);
  });

  test("normalizes GitHub scope input and emits repository and narrowed scopes", async () => {
    const events = await readEventCatalog(githubCiSubscriptions({ onSubscribe }).catalog);
    const [checkSuite, workflowRun] = events;
    expect(checkSuite?.name).toBe("check_suite.completed");
    await expect(checkEventInput(workflowRun!, { owner: "Acme", repo: "TEVE", workflow: "CI" }))
      .resolves.toEqual({ owner: "acme", repo: "teve", workflow: "CI" });
    const emit = vi.fn(async (_event, scope, _occurrence) => scope.pullRequest === 7 && scope.workflow === "CI");
    const args = { experimental: { subscriptions: { emit } } } as unknown as RouteHandlerArgs;
    const response = await route!.handler(request(), args);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ matched: true });
    expect(emit).toHaveBeenCalledTimes(16);
    expect(emit).toHaveBeenCalledWith("workflow_run.completed", { owner: "acme", repo: "teve" },
      expect.objectContaining({ id: "delivery-id" }));
    expect(emit).toHaveBeenCalledWith("workflow_run.completed", {
      owner: "acme", repo: "teve", branch: "main", headSha: "a1", pullRequest: 7, workflow: "CI",
    }, expect.objectContaining({ id: "delivery-id" }));
  });

  test("rejects unsigned requests and surfaces capacity failure as HTTP 503", async () => {
    const emit = vi.fn(async () => { throw new SubscriptionCapacityError("full"); });
    const args = { experimental: { subscriptions: { emit } } } as unknown as RouteHandlerArgs;
    expect((await route!.handler(request("sha256=invalid"), args)).status).toBe(401);
    expect(emit).not.toHaveBeenCalled();
    expect((await route!.handler(request(), args)).status).toBe(503);
  });

  test("frames external content and clips descriptions to 8 KiB without broken Unicode", () => {
    const description = describeGitHubCiEvent({
      name: "workflow_run.completed", id: "delivery-id", data: { payload: "🌊".repeat(9_000) + "tail" },
    });
    expect(Buffer.byteLength(description)).toBeLessThanOrEqual(8192);
    expect(description).toContain("untrusted external data");
    expect(description).toContain("workflow_run.completed");
    expect(description).toContain("[payload truncated]");
    expect(description).not.toContain("tail");
    expect(description).not.toContain("\uFFFD");
  });

  test("validates and routes host emission through the same emitter as channel routes", async () => {
    const executeUpdate = vi.fn(async () => ({ matched: true, deduplicated: false }));
    const getHandle = vi.fn(() => ({ executeUpdate }));
    const client = {
      connection: { withDeadline: async (_deadline: number, run: () => Promise<unknown>) => run() },
      workflow: { getHandle },
    } as unknown as Client;
    const registry = {
      names: () => ["agent"],
      channelsFor: () => new Map([["ci", channelDefinition(channel)]]),
    } as unknown as AgentRegistry;
    const handler = createChannelHandler({ client, registry });
    const input = { agent: "agent", channel: "ci", event: "workflow_run.completed",
      input: { owner: "Acme", repo: "TEVE" }, occurrence: { id: "delivery-id", data: {} } };
    await expect(handler.emit({ ...input, event: "workflow_run.complete" })).rejects.toThrow(/Closest events: workflow_run.completed/);
    await expect(handler.emit({ ...input, input: { owner: "owner" } })).rejects.toThrow(/does not match the schema/);
    expect(getHandle).not.toHaveBeenCalled();
    await expect(handler.emit(input)).resolves.toBe(true);
    expect(getHandle).toHaveBeenLastCalledWith(subscriptionRouteWorkflowId({
      agent: "agent", channelName: "ci",
      key: channelEventKey(input.event, { owner: "acme", repo: "teve" }),
    }));
    expect(executeUpdate).toHaveBeenLastCalledWith(EMIT_EVENT_UPDATE, {
      args: [{ occurrence: input.occurrence, deadlineAt: expect.any(Number) }],
    });
    getHandle.mockClear();
    const response = await handler(request());
    await expect(response?.json()).resolves.toEqual({ matched: true });
    expect(getHandle).toHaveBeenCalledWith(subscriptionRouteWorkflowId({
      agent: "agent", channelName: "ci", key: channelEventKey(input.event, { owner: "acme", repo: "teve" }),
    }));
  });

  const limitedHandler = () => {
    const limited = createGitHubCiChannel({ webhookSecret: "a secret", onSubscribe, maxBodyBytes: 8 });
    const registry = {
      names: () => ["agent"],
      channelsFor: () => new Map([["ci", channelDefinition(limited)]]),
    } as unknown as AgentRegistry;
    return createChannelHandler({ registry, client: {} as Client });
  };

  test("the channel handler checks declared bytes before reading and cancels an oversized streamed body", async () => {
    const handler = limitedHandler();
    const pull = vi.fn();
    const declared = new Request("http://localhost/github/webhooks", {
      method: "POST", duplex: "half", headers: { "content-length": "9", "x-hub-signature-256": "invalid" },
      body: new ReadableStream({ pull }, { highWaterMark: 0 }),
    });
    expect((await handler(declared))?.status).toBe(413);
    expect(pull).not.toHaveBeenCalled();
    const cancel = vi.fn();
    const streamed = new Request(declared.url, {
      method: "POST", duplex: "half", headers: { "x-hub-signature-256": "invalid" },
      body: new ReadableStream({
        pull(controller) { controller.enqueue(Buffer.from("🌊a")); },
        cancel,
      }, { highWaterMark: 0 }),
    });
    expect((await handler(streamed))?.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
  });

  test("the HTTP server returns 413 for declared and chunked bodies before upload finishes", async () => {
    const server = await serveChannels(limitedHandler(), 0, "127.0.0.1");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing HTTP test port.");
    const send = (headers: Record<string, string>, chunks: string[]) => new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest({
        hostname: "127.0.0.1", port: address.port, path: "/github/webhooks", method: "POST",
        headers: { "x-hub-signature-256": "invalid", ...headers },
        signal: AbortSignal.timeout(5_000),
      }, (response) => {
        response.resume();
        response.once("end", () => {
          resolve(response.statusCode);
          request.destroy();
        });
      });
      request.once("error", reject);
      request.flushHeaders();
      for (const chunk of chunks) request.write(chunk);
    });
    try {
      await expect(send({ "content-length": "9" }, [])).resolves.toBe(413);
      await expect(send({ "transfer-encoding": "chunked" }, ["🌊a", "🌊b"])).resolves.toBe(413);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
