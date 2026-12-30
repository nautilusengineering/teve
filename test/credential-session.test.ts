import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { MockLanguageModelV4 } from "ai/test";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn, submitMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { defineDynamic } from "../src/define.js";
import { ConnectionAuthorizationRequiredError } from "../src/connections/index.js";
import { AgentRegistry, createTeveWorker, createConnectionCallbackRoutes, defineModel } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const credentialLogs: string[] = [];
const user = (principalId: string) => ({ principalType: "user", authenticator: "test", principalId, attributes: { tenant: "a" } });

test("a protected model uses each caller's credential inside the worker only", async () => {
  Runtime.install({ logger: new DefaultLogger("WARN", (entry) => {
    const text = inspect(entry, { depth: 8 });
    if (text.includes("fixture-worker-key-") || text.includes("private-model-fixture-credential")) credentialLogs.push(text);
  }) });
  const root = copyFixture();
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `
    export default { model: globalThis[Symbol.for("teve.test.credential-isolation")], compaction: false };
  `);
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const mock = createMockProvider();
  const resolved: string[] = [];
  const key = "fixture-worker-key-";
  const testKey = Symbol.for("teve.test.credential-isolation");
  Reflect.set(globalThis, testKey, defineModel({
    id: "protected", authKey: "account",
    auth: {
      principalType: "user",
      async getToken({ principal }) {
        if (principal.type !== "user") throw new Error("Expected a user.");
        return { token: key + principal.attributes?.tenant };
      },
    },
    create({ token }) {
      resolved.push(token);
      return mock.vip;
    },
  }));
  const worker = await createTeveWorker({ root, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  try {
    for (const tenant of ["first", "second", ""]) {
      const ref = { agent: "echo", session: "credential-" + tenant };
      const auth = tenant ? {
        principalType: "user", authenticator: "test", principalId: "same", attributes: { tenant },
      } : undefined;
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, { ...ref, auth, text: "say ok" })) events.push(event);
      expect(events.at(-1)?.type).toBe(tenant ? "turn.end" : "turn.error");
      const history = await env.client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
      for (const event of history.events ?? []) {
        const payloads = event.activityTaskCompletedEventAttributes?.result ?? event.activityTaskScheduledEventAttributes?.input;
        for (const payload of payloads?.payloads ?? []) {
          expect(new TextDecoder().decode(payload.data ?? undefined)).not.toContain(key);
        }
      }
    }
    expect(resolved).toEqual([key + "first", key + "second"]);
    expect(mock.vip.doStreamCalls).toHaveLength(2);
    expect(mock.model.doStreamCalls).toHaveLength(0);
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, testKey);
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  { outcome: "accepted", rejected: false, rejectedCallback: false },
  { outcome: "accepted", rejected: true, rejectedCallback: false },
  { outcome: "accepted", rejected: true, rejectedCallback: true },
  { outcome: "declined", rejected: false, rejectedCallback: false },
  { outcome: "expired", rejected: false, rejectedCallback: false },
] as const)(
  "an authored model settles $outcome sign-in between model steps (rejected: $rejected, rejected callback: $rejectedCallback)",
  async ({ outcome, rejected, rejectedCallback }) => {
    const root = copyFixture();
    const cli = temporalCliPath()!;
    const env = await TestWorkflowEnvironment.createLocal({
      server: {
        executable: { type: "existing-path", path: cli },
        extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=20"],
      },
    });
    const mock = createMockProvider();
    const secret = "private-model-fixture-credential";
    let stored: string | undefined;
    let reads = 0;
    let calls = 0;
    let exchanges = 0;
    let evictions = 0;
    let providerRejections = 0;
    const definition = defineModel({
      id: "protected", authKey: "account",
      auth: {
        principalType: "user",
        async getToken() {
          if (++reads === 1) return { token: secret + "-initial" };
          if (rejected && reads <= 3) return { token: secret + "-rejected" };
          if (stored === undefined) throw new ConnectionAuthorizationRequiredError("account");
          return { token: stored };
        },
        evict() {
          evictions++;
        },
        async startAuthorization() {
          return { challenge: {
            url: "https://model.example.test/consent",
            ...(outcome === "expired" && { expiresAt: new Date(Date.now() + 1_000).toISOString() }),
          } };
        },
        async completeAuthorization({ callback }) {
          exchanges++;
          expect(callback.params.code).toBe("good");
          stored = secret;
          return { token: stored };
        },
      },
      create({ token }) {
        if (token.endsWith("-rejected") || (token === secret && rejectedCallback)) {
          return new MockLanguageModelV4({ async doStream() {
            providerRejections++;
            throw Object.assign(new Error(token), { statusCode: 401 });
          } });
        }
        return mock.model;
      },
    });
    const key = Symbol.for("teve.test.credential-session");
    const select = defineDynamic(() => ({ model: definition, modelContextWindowTokens: 20_000 }));
    Reflect.set(globalThis, key, { select, called: () => { calls++; } });
    writeFileSync(path.join(root, "agents/echo/agent.ts"), `
      export default {
        model: globalThis[Symbol.for("teve.test.credential-session")].select,
        dynamicDefinitions: "step",
        compaction: false,
      };
    `);
    mkdirSync(path.join(root, "agents/echo/tools"), { recursive: true });
    writeFileSync(path.join(root, "agents/echo/tools/model_probe.ts"), `
      export default { description: "Run the probe", inputSchema: {
        type: "object", properties: {}, additionalProperties: false
      }, async execute() {
        globalThis[Symbol.for("teve.test.credential-session")].called();
        return { ok: true };
      } };
    `);
    const registry = new AgentRegistry(root);
    registry.publicUrl = "https://project.test";
    expect(await registry.load()).toEqual([]);
    let worker: Worker | undefined;
    let running: Promise<void> | undefined;
    try {
      worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider: mock.provider });
      running = worker.run();
      const ref = { agent: "echo", session: "credential-interactive" };
      const auth = user("user");
      const handle = env.client.workflow.getHandle(sessionWorkflowId(ref));
      const callback = createConnectionCallbackRoutes({ client: env.client });
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, { ...ref, auth, text: 'call model_probe {}' })) events.push(event);
      const challenge = events.find(event => event.type === "signin.asked")!;
      expect(challenge).toMatchObject({ name: "eve__model__account", turnId: expect.any(String) });
      expect(events.at(-1)).toMatchObject({ type: "turn.paused", turnId: challenge.turnId });
      expect(calls).toBe(1);
      const offset = await sessionStreamOffset(env.client, ref);
      const before = (await handle.describe()).runId;
      if (outcome === "accepted" && !rejected) {
        worker.shutdown();
        await running;
        worker = undefined;
        const replacement = new AgentRegistry(root);
        replacement.publicUrl = registry.publicUrl;
        expect(await replacement.load()).toEqual([]);
        worker = await createTeveWorker({ root, registry: replacement, connection: env.nativeConnection, provider: mock.provider });
        running = worker.run();
        expect((await handle.describe()).runId).toBe(before);
      }
      if (outcome !== "expired") {
        const query = outcome === "accepted" ? "?code=good" : "?error=access_denied";
        expect((await callback(new Request(challenge.callbackUrl + query)))?.status).toBe(200);
      }
      for await (const event of streamTurn(env.client, ref, offset)) events.push(event);
      expect(events.find(event => event.type === "signin.settled")).toMatchObject({ outcome });
      const answered = outcome === "accepted" && !rejectedCallback;
      expect(events.at(-1)).toMatchObject(answered
        ? { type: "turn.end" } : { type: "turn.error", code: "MODEL_AUTHORIZATION_FAILED" });
      expect(calls).toBe(1);
      expect(exchanges).toBe(outcome === "accepted" ? 1 : 0);
      expect(mock.model.doStreamCalls).toHaveLength(answered ? 2 : 1);
      expect(providerRejections).toBe(rejectedCallback ? 3 : rejected ? 2 : 0);
      expect(evictions).toBe(providerRejections);
      expect(JSON.stringify(events)).not.toContain(secret);
      await expect.poll(async () => (await handle.describe()).runId).not.toBe(before);
      const history = await env.client.workflow.getHandle(sessionWorkflowId(ref), before).fetchHistory();
      const scan = (value: unknown): void => {
        if (value instanceof Uint8Array) expect(new TextDecoder().decode(value)).not.toContain(secret);
        else if (typeof value === "string") expect(value).not.toContain(secret);
        else if (value !== null && typeof value === "object") Object.values(value).forEach(scan);
      };
      scan(history);
      expect(credentialLogs).toEqual([]);
    } finally {
      worker?.shutdown();
      await running;
      await env.teardown();
      Reflect.deleteProperty(globalThis, key);
      rmSync(root, { recursive: true, force: true });
    }
  });

test("a different verified steering user cannot send a joined prompt on the original credential", async () => {
  const root = copyFixture();
  const cli = temporalCliPath()!;
  const env = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: cli } },
  });
  const begun = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const mock = createMockProvider();
  const credentials: string[] = [];
  const key = Symbol.for("teve.test.credential-steering");
  Reflect.set(globalThis, key, defineModel({
    id: "protected",
    authKey: "account",
    auth: {
      principalType: "user",
      async getToken({ principal }) {
        if (principal.type !== "user") throw new Error("Expected a user.");
        credentials.push(principal.id);
        return { token: `fixture-credential-${principal.id}` };
      },
    },
    create: () => new MockLanguageModelV4({
      async doStream(options) {
        begun.resolve();
        await release.promise;
        return await mock.model.doStream(options);
      },
    }),
  }));
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `
    export default { model: globalThis[Symbol.for("teve.test.credential-steering")], compaction: false };
  `);
  mkdirSync(path.join(root, "agents/echo/tools"), { recursive: true });
  writeFileSync(path.join(root, "agents/echo/tools/model_probe.ts"), `
    export default { description: "Run the probe", inputSchema: {
      type: "object", properties: {}, additionalProperties: false
    }, execute: () => ({ ok: true }) };
  `);
  const worker = await createTeveWorker({ root, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  try {
    const ref = { agent: "echo", session: "credential-steering" };
    const events: SessionOutput[] = [];
    const turn = (async () => {
      for await (const event of sendMessage(env.client, { ...ref, auth: user("original"), text: "call model_probe {}" })) {
        events.push(event);
      }
    })();
    await begun.promise;
    await submitMessage(env.client, { ...ref, auth: user("other"), text: "say joined" });
    release.resolve();
    await turn;
    expect(events.at(-1)).toMatchObject({ type: "turn.error", code: "MODEL_AUTHORIZATION_FAILED" });
    expect(credentials.filter(id => id === "original")).toEqual(["original"]);
    expect(mock.model.doStreamCalls.map(({ prompt }) => JSON.stringify(prompt)).filter(prompt => prompt.includes("joined"))).toHaveLength(0);
  } finally {
    release.resolve();
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
  }
});
