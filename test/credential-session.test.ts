import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { defaultPayloadConverter } from "@temporalio/common";
import { MockLanguageModelV4 } from "ai/test";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { expect, test, vi } from "vitest";
import { pendingInteractions, sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn, submitMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { defineDynamic } from "../src/define.js";
import { ConnectionAuthorizationRequiredError } from "../src/connections/index.js";
import { AgentRegistry, createTeveWorker, createConnectionCallbackRoutes, defineModel } from "../src/worker.js";
import { copyFixture, waitForSessionEvent } from "./helpers.js";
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
          const data = payload.data;
          if (data == null) continue;
          const bytes = typeof data === "string" ? Buffer.from(data, "base64") : Buffer.from(data);
          expect(bytes.toString("utf8")).not.toContain(key);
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
  { outcome: "accepted", rejected: false, rejectedCallback: false, transientCallback: true },
  { outcome: "accepted", rejected: false, rejectedCallback: false },
  { outcome: "accepted", rejected: true, rejectedCallback: false },
  { outcome: "accepted", rejected: true, rejectedCallback: true },
  { outcome: "declined", rejected: false, rejectedCallback: false },
  { outcome: "expired", rejected: false, rejectedCallback: false },
] as const)(
  "an authored model settles $outcome sign-in between model steps (rejected: $rejected, rejected callback: $rejectedCallback, transient callback: $transientCallback)",
  async ({ outcome, rejected, rejectedCallback, ...fixture }) => {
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
    let callbackFailures = 0;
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
        if ("transientCallback" in fixture && token === secret && callbackFailures === 0) {
          return new MockLanguageModelV4({ async doStream() {
            callbackFailures++;
            throw Object.assign(new Error(token), { statusCode: 500, responseHeaders: { "retry-after": "0.01" } });
          } });
        }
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
      if (outcome === "accepted" && !rejected && !("transientCallback" in fixture)) {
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
      expect(callbackFailures).toBe("transientCallback" in fixture ? 1 : 0);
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

test.each([
  { name: "429 Retry-After then 500 then success", statuses: [429, 500], evictions: 0, succeeded: true, retryAfter: 1.25 },
  { name: "a dropped connection then success", statuses: ["dropped"], evictions: 0, succeeded: true },
  { name: "401 during a retry then success", statuses: [429, 401, 500], evictions: 1, succeeded: true },
  { name: "a second 401 after renewal", statuses: [429, 401, 500, 401], evictions: 2, succeeded: false },
  { name: "provider retries exhausted", statuses: [429, 500, 503, 503, 503], evictions: 0, succeeded: false },
  { name: "the first token takes longer than the heartbeat timeout", statuses: [], evictions: 0, succeeded: true, slow: true },
])("a credentialed turn handles $name", async ({ statuses, evictions, succeeded, slow, retryAfter }) => {
  const root = copyFixture();
  const cli = temporalCliPath()!;
  const env = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: cli } },
  });
  const mock = createMockProvider();
  const secret = "private-model-fixture-credential-retry";
  const key = Symbol.for("teve.test.credential-retry");
  const seen: string[] = [];
  const responseStatuses = statuses.slice();
  const started: number[] = [];
  let evicted = 0;
  Reflect.set(globalThis, key, defineModel({
    id: "protected", authKey: "retry",
    auth: {
      async getToken() { return { token: secret + "-" + seen.length }; },
      evict() { evicted++; },
    },
    create({ token }) {
      return new MockLanguageModelV4({
        async doStream(options) {
          seen.push(token);
          started.push(Date.now());
          if (slow) await delay(31_000);
          const statusCode = responseStatuses.shift();
          if (statusCode === "dropped") throw new TypeError(token, { cause: new Error("connection reset") });
          if (statusCode !== undefined) throw Object.assign(new Error(token), {
            name: "AI_APICallError",
            statusCode,
            responseBody: `body with ${token}`,
            responseHeaders: { "retry-after": String(statusCode === 429 ? retryAfter ?? 0.01 : 0.01), authorization: token },
          });
          return await mock.model.doStream(options);
        },
      });
    },
  }));
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `
    export default { model: globalThis[Symbol.for("teve.test.credential-retry")], compaction: false };
  `);
  const worker = await createTeveWorker({ root, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  try {
    const ref = { agent: "echo", session: "credential-retry" };
    const events: SessionOutput[] = [];
    for await (const event of sendMessage(env.client, { ...ref, text: "say finished" })) events.push(event);
    if (succeeded) expect(events.at(-1)).toEqual({ type: "turn.end", text: "finished" });
    else expect(events.at(-1)).toMatchObject({ type: "turn.error", code: evictions ? "MODEL_AUTHORIZATION_FAILED" : "MODEL_CALL_FAILED" });
    const expectedCalls = statuses.length + Number(succeeded);
    expect(events.filter(event => event.type === "text.reset")).toHaveLength(expectedCalls - 1);
    expect(seen).toEqual(Array.from({ length: expectedCalls }, (_, index) => `${secret}-${index}`));
    expect(evicted).toBe(evictions);
    if (retryAfter !== undefined) expect(started[1]! - started[0]!).toBeGreaterThanOrEqual(retryAfter * 1000);
    expect(JSON.stringify(events)).not.toContain(secret);
    const history = await env.client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory();
    expect(inspect(history, { depth: null })).not.toContain(secret);
    if (!succeeded && evictions === 0) {
      const failures = history.events!.flatMap(event => event.activityTaskFailedEventAttributes?.failure ?? []);
      expect(failures).toHaveLength(1);
      const details = failures[0]?.applicationFailureInfo?.details?.payloads?.[0];
      expect(defaultPayloadConverter.fromPayload(details!)).toEqual({
        statusCode: 503,
        errorClass: "AI_APICallError",
        retryAfterMs: 10,
      });
    }
    expect(credentialLogs).toEqual([]);
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a delegated subagent's model sign-in reaches the parent's requester", async () => {
  vi.stubEnv("TEVE_CODE_MODE_SIGNING_KEY", "test-model-sign-in-signing-key-0001");
  const root = copyFixture();
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
  );
  const mock = createMockProvider();
  let stored: string | undefined;
  const key = Symbol.for("teve.test.child-sign-in");
  Reflect.set(globalThis, key, defineModel({
    id: "protected", authKey: "account",
    auth: {
      principalType: "user",
      async getToken() {
        if (stored === undefined) throw new ConnectionAuthorizationRequiredError("account");
        return { token: stored };
      },
      async startAuthorization() {
        return { challenge: { url: "https://model.example.test/consent" } };
      },
      async completeAuthorization() {
        stored = "private-model-fixture-credential";
        return { token: stored };
      },
    },
    create: () => mock.vip,
  }));
  const parent = path.join(root, "agents/echo");
  const child = path.join(parent, "subagents/reviewer");
  mkdirSync(path.join(parent, "tools"), { recursive: true });
  mkdirSync(child, { recursive: true });
  writeFileSync(path.join(parent, "agent.ts"), 'export default { model: "mock", compaction: false };');
  writeFileSync(path.join(parent, "tools/foreground.ts"),
    'import { workflow } from "@nautilusengineering/teve/tools/workflow"; export default workflow();');
  writeFileSync(path.join(child, "agent.ts"), `
    export default { description: "Review work", model: globalThis[Symbol.for("teve.test.child-sign-in")], compaction: false };
  `);
  writeFileSync(path.join(child, "instructions.md"), "Review the work.");
  const registry = new AgentRegistry(root);
  registry.publicUrl = "https://project.test";
  expect(await registry.load()).toEqual([]);
  const worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  try {
    const ref = { agent: "echo", session: "child-model-sign-in" };
    const auth = user("user");
    const js = 'return await ctx.agent("reviewer", { message: "say reviewed" });';
    await submitMessage(env.client, { ...ref, auth, approvals: true, text: "call foreground " + JSON.stringify({ js }) });
    await expect.poll(() => pendingInteractions(env.client, ref, auth), { timeout: 20_000 }).toHaveLength(1);
    const [prompt] = await pendingInteractions(env.client, ref, auth);
    expect(prompt).toMatchObject({
      request: { kind: "sign-in", link: { url: "https://model.example.test/consent" } },
      origin: { sessionId: expect.any(String) },
    });
    const { runId } = await env.client.workflow.getHandle(sessionWorkflowId(ref)).describe();
    const childId = `teve:task:${runId}:${prompt!.origin!.sessionId}`;
    let callbackUrl = "";
    await waitForSessionEvent(env.client, childId, (event) => {
      if (event.type !== "signin.asked") return false;
      callbackUrl = event.callbackUrl;
      return true;
    });
    const callback = createConnectionCallbackRoutes({ client: env.client });
    expect((await callback(new Request(callbackUrl + "?code=good")))?.status).toBe(200);
    await waitForSessionEvent(env.client, sessionWorkflowId(ref), (event) => event.type === "turn.end" && event.text.includes("reviewed"));
    expect(mock.vip.doStreamCalls).toHaveLength(1);
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});

test("foreground compaction signs in and summarizes with the verified caller's model credential", async () => {
  const root = copyFixture();
  const cli = temporalCliPath()!;
  const env = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: cli } },
  });
  const mock = createMockProvider();
  const key = Symbol.for("teve.test.credential-compaction");
  const summaries: string[] = [];
  let missing = false;
  let granted = false;
  let exchanges = 0;
  Reflect.set(globalThis, key, defineModel({
    id: "protected", authKey: "summary",
    auth: {
      principalType: "user",
      async getToken({ principal }) {
        if (principal.type !== "user") throw new Error("Expected a user.");
        if (principal.id === "bob" && missing && !granted) throw new ConnectionAuthorizationRequiredError("summary");
        return { token: `summary-fixture-${principal.id}${principal.id === "bob" && granted ? "-granted" : ""}` };
      },
      evict({ principal }) {
        expect(principal).toMatchObject({ type: "user", id: "bob" });
        missing = true;
      },
      async startAuthorization({ principal }) {
        expect(principal).toMatchObject({ type: "user", id: "bob" });
        return { challenge: { url: "https://model.example.test/summary" } };
      },
      async completeAuthorization({ principal, callback }) {
        expect(principal).toMatchObject({ type: "user", id: "bob" });
        expect(callback.params.code).toBe("summary");
        exchanges++;
        granted = true;
        return { token: "summary-fixture-bob-granted" };
      },
    },
    create({ token }) {
      return new MockLanguageModelV4({
        doStream: options => mock.model.doStream(options),
        async doGenerate(options) {
          summaries.push(token);
          if (token === "summary-fixture-bob") throw Object.assign(new Error("Rejected"), { statusCode: 401 });
          return await mock.model.doGenerate(options);
        },
      });
    },
  }));
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `
    export default {
      model: globalThis[Symbol.for("teve.test.credential-compaction")],
      compaction: { contextWindow: 8000, threshold: 0.45, strategy: "text" },
    };
  `);
  const registry = new AgentRegistry(root);
  registry.publicUrl = "https://project.test";
  expect(await registry.load()).toEqual([]);
  const worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  try {
    const ref = { agent: "echo", session: "credential-compaction" };
    const callback = createConnectionCallbackRoutes({ client: env.client });
    const turn = async (principalId: string, index: number) => {
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, {
        ...ref, auth: user(principalId), text: `${index} ${"word ".repeat(240)}`,
      })) events.push(event);
      return events;
    };
    expect((await turn("alice", 0)).at(-1)?.type).toBe("turn.end");
    let paused: Extract<SessionOutput, { type: "signin.asked" }> | undefined;
    for (let index = 1; index < 12; index++) {
      const events = await turn("bob", index);
      paused = events.find(event => event.type === "signin.asked");
      if (paused !== undefined) {
        expect(events.some(event => event.type === "context.started" && event.kind === "compaction")).toBe(true);
        expect(events.at(-1)).toMatchObject({ type: "turn.paused", turnId: paused.turnId });
        break;
      }
      expect(events.at(-1)?.type).toBe("turn.end");
    }
    expect(paused).toMatchObject({ name: "eve__model__summary", principalId: "bob" });
    const offset = await sessionStreamOffset(env.client, ref);
    expect((await callback(new Request(paused!.callbackUrl + "?code=summary")))?.status).toBe(200);
    const continued: SessionOutput[] = [];
    for await (const event of streamTurn(env.client, ref, offset)) continued.push(event);
    expect(continued.find(event => event.type === "context.settled")).toMatchObject({ kind: "compaction", outcome: "completed" });
    expect(continued.at(-1)?.type).toBe("turn.end");
    expect(summaries).toEqual(["summary-fixture-bob", "summary-fixture-bob-granted"]);
    expect(exchanges).toBe(1);
    expect(JSON.stringify(continued)).not.toContain("summary-fixture-");
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a credentialed overflow retries the same step with the completed tool result", async () => {
  const root = copyFixture("compaction");
  const env = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: temporalCliPath()! } },
  });
  const mock = createMockProvider();
  const key = Symbol.for("teve.test.credential-overflow");
  const secret = "private-model-fixture-credential-overflow";
  const prompts: string[] = [];
  let summaries = 0;
  Reflect.set(globalThis, key, defineModel({
    id: "protected", authKey: "overflow",
    auth: { async getToken() { return { token: secret }; } },
    create({ token }) {
      return new MockLanguageModelV4({
        async doStream(options) {
          prompts.push(JSON.stringify(options.prompt));
          if (prompts.length === 3) throw Object.assign(new Error(token), {
            statusCode: 413,
            data: { error: { code: "context_length_exceeded" } },
          });
          return await mock.model.doStream(options);
        },
        async doGenerate(options) {
          summaries++;
          return await mock.model.doGenerate(options);
        },
      });
    },
  }));
  writeFileSync(path.join(root, "agents/compactor/agent.ts"), `
    export default { model: globalThis[Symbol.for("teve.test.credential-overflow")], compaction: { contextWindow: 4000, threshold: 0.5 } };
  `);
  const worker = await createTeveWorker({ root, connection: env.nativeConnection, provider: mock.provider });
  const running = worker.run();
  const ref = { agent: "compactor", session: "credential-overflow" };
  try {
    const send = async (text: string) => {
      const events: SessionOutput[] = [];
      for await (const event of sendMessage(env.client, { ...ref, text })) events.push(event);
      return events;
    };
    await send("say older context");
    const events = await send('call big {"size":300}');
    expect(events.at(-1)?.type).toBe("turn.end");
    expect(events.filter(event => event.type === "tool.call")).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "context.settled", outcome: "completed" }));
    expect(summaries).toBe(1);
    expect(prompts).toHaveLength(4);
    expect(prompts[3]).toContain("y".repeat(300));
    expect(inspect(await env.client.workflow.getHandle(sessionWorkflowId(ref)).fetchHistory(), { depth: null })).not.toContain(secret);
  } finally {
    worker.shutdown();
    await running;
    await env.teardown();
    Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
  }
});
