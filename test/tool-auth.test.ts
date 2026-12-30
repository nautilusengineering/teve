import { appendFileSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Context } from "@temporalio/activity";
import type { Client } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as activityModule from "../src/activities.js";
import { type AskedSignIn, answerQuestion, cancelTurn, getTurnState, pendingInteractions, respond, sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { ConnectionAuthorizationRequiredError, type InteractiveAuthorizationDefinition } from "../src/connections/index.js";
import { INLINE_SIGN_IN_REQUIRED } from "../src/tool-auth-ref.js";
import { inlineToolAuthorization } from "../src/tools/inline-auth.js";
import { withModelCall } from "../src/vendor/eve/connections/runtime/identity-hold.js";
import { DEFAULT_TASK_QUEUE, EVENTS_QUERY, MESSAGE_UPDATE, SESSION_WORKFLOW, type EventsPage, type MessageInput, type TurnOutcome } from "../src/types.js";
import { AgentRegistry, createConnectionCallbackRoutes, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

const secret = "private-bearer-token-during-tool-auth";
const revoked = "revoked-bearer-token-during-tool-auth";
const granted = new Map<string, string>();
const entries: { callId: string; sender: string; behavior: string }[] = [];
const rejected: string[] = [];
const starts: { key: string; url: string; principalId: string }[] = [];
const exchanges: { key: string; principalId: string }[] = [];
const caller = (name: string) => ({ principalType: "user", principalId: name, authenticator: "test", attributes: {} });
const slot = (id: string, key: string) => `${id}:${key}`;
let challengeMs: number | undefined;
let cancellingStart: (() => void) | undefined;
let staticCalls = 0;
const ordinaryResults = new Map<string, unknown>();
const authorizationFailures: ApplicationFailure[] = [];

const interactive = (key: string): InteractiveAuthorizationDefinition<{ nonce: string }> => ({
  principalType: "user",
  async getToken({ principal }) {
    const token = principal.type === "user" ? granted.get(slot(principal.id, key)) : undefined;
    if (token === undefined) throw new ConnectionAuthorizationRequiredError(key);
    return { token };
  },
  async startAuthorization({ principal, callbackUrl, connection }) {
    if (principal.type !== "user") throw new Error("Expected a user.");
    expect(connection.url).toBe(`https://${key}.test`);
    starts.push({ key, url: callbackUrl, principalId: principal.id });
    if (cancellingStart !== undefined) {
      const abort = Context.current().cancellationSignal;
      cancellingStart();
      await new Promise<void>((_resolve, reject) => abort.addEventListener("abort", () => reject(abort.reason), { once: true }));
    }
    return {
      challenge: {
        url: `https://${key}.test/sign-in`,
        ...(challengeMs && { expiresAt: new Date(Date.now() + challengeMs).toISOString() }),
      },
      resume: { nonce: key },
    };
  },
  async completeAuthorization({ principal, callback, resume }) {
    if (principal.type !== "user") throw new Error("Expected a user.");
    exchanges.push({ key, principalId: principal.id });
    if (callback.params.code !== "good" || resume?.nonce !== key) throw new Error(`Invalid callback for ${secret}`);
    granted.set(slot(principal.id, key), secret);
    return { token: secret, expiresAt: Date.now() + 60_000, providerSubject: key };
  },
});

const providers = {
  first: interactive("first"),
  second: interactive("second"),
  static: { async getToken() { staticCalls++; return { token: secret, providerSubject: "app" }; } },
};

let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let callback: ReturnType<typeof createConnectionCallbackRoutes>;
let toolPath: string;

type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
let callNumber = 0;
const model = new MockLanguageModelV4({
  async doStream({ prompt }) {
    const message = prompt.at(-1);
    const text = message?.role === "user"
      ? message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("") : "";
    const input = text.startsWith("call ") ? text.slice(5) : undefined;
    const tools = input === "prompt-mix" ? [
      ["ask_question", JSON.stringify({
        question: "Which color?", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cool" }],
      })],
      ["authorized", "{}"], ["authorized", '{"behavior":"second"}'],
    ] : input === "parallel" ? [["authorized", "{}"], ["authorized", "{}"]]
      : input === undefined ? [] : [["authorized", input]];
    const calls: Part[] = tools.map(([toolName, input]) => ({
      type: "tool-call", toolName: toolName!, toolCallId: `call-${++callNumber}`, input: input!,
    }));
    const count = calls.length;
    const answer: Part[] = [
      { type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta: "done" }, { type: "text-end", id: "reply" },
    ];
    return { stream: convertArrayToReadableStream<Part>([
      { type: "stream-start", warnings: [] }, ...(count ? calls : answer),
      { type: "finish", finishReason: { unified: count ? "tool-calls" : "stop", raw: undefined }, usage: {
        inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      } },
    ]) };
  },
});

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const nonRetryable = (token: string) =>
    ApplicationFailure.nonRetryable(`Tool failed with ${token}`, "AuthBusinessFailure", token);
  Object.assign(globalThis, { [Symbol.for("teve.test.inline-auth")]: { providers, entries, rejected, revoked, nonRetryable } });
  root = copyFixture("connections");
  rmSync(path.join(root, "agents/linker/connections"), { recursive: true });
  writeFileSync(path.join(root, "agents/linker/tools/ask_question.ts"), 'export { default } from "@nautilusengineering/teve/tools/ask_question";');
  toolPath = path.join(root, "agents/linker/tools/authorized.ts");
  writeFileSync(toolPath, `
    import { defineTool } from "@nautilusengineering/teve/tools";
    const test = globalThis[Symbol.for("teve.test.inline-auth")];

    export default defineTool({
      description: "Do authorized work.",
      inputSchema: { type: "object", properties: { behavior: { type: "string" } } },
      retries: 2,
      timeout: "2 seconds",
      async execute({ behavior = "normal" }, ctx) {
        test.entries.push({ callId: ctx.callId, sender: ctx.session.auth.current?.principalId, behavior });
        if (behavior === "static" || behavior === "leak" || behavior === "non-retryable") {
          const a = await ctx.getToken(test.providers.static);
          const b = await ctx.getToken(test.providers.static);
          if (behavior === "non-retryable") throw test.nonRetryable(a.token);
          return behavior === "leak" ? { accidental: a.token } : { matched: a === b, subject: a.providerSubject };
        }
        if (behavior === "plain") return { output: "user data", inlineAuthResult: "v2", error: "also user data" };
        if (behavior === "sandbox") await ctx.getSandbox();
        const options = (name) => ({ authKey: name, displayName: name, connection: { url: "https://" + name + ".test" } });
        const key = behavior === "second" ? "second" : "first";
        const token = await ctx.getToken(test.providers[key], options(key));
        if (behavior === "two") await ctx.getToken(test.providers.second, options("second"));
        if (token.token === test.revoked || behavior === "reject") {
          test.rejected.push(ctx.callId);
          ctx.requireAuth(test.providers.first, options("first"));
        }
        if (behavior === "business") throw new Error("Business error " + token.token);
        if (behavior === "ambiguous") await new Promise((resolve) => setTimeout(resolve, 2800));
        return { ok: true, ...(behavior === "approved" && { responder: ctx.approval?.responder.principalId }) };
      },
    });
  `);
  const sandboxed = path.join(root, "agents/sandboxed");
  cpSync(path.join(root, "agents/linker"), sandboxed, { recursive: true });
  cpSync(new URL("./fixtures/sandbox/agents/coder/agent/sandbox", import.meta.url), path.join(sandboxed, "sandbox"), {
    recursive: true,
  });
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  registry.publicUrl = "https://project.test";
  const cli = temporalCliPath()!;
  environment = await TestWorkflowEnvironment.createLocal({ server: { executable: { type: "existing-path", path: cli } } });
  client = environment.client;
  callback = createConnectionCallbackRoutes({ client });
  const createActivities = activityModule.createActivities;
  const mock = vi.spyOn(activityModule, "createActivities").mockImplementation((...args) => {
    const activities = createActivities(...args);
    return {
      ...activities,
      async runTool(input) {
        if ((input.input as { behavior?: string }).behavior === "legacy-result") {
          return { output: { temp: 20 }, error: "a field in the tool's data" };
        }
        try {
          const result = await activities.runTool(input);
          if ((input.input as { behavior?: string }).behavior === "plain") {
            ordinaryResults.set(input.agent, { input, result });
          }
          return result;
        } catch (error) {
          if (error instanceof ApplicationFailure && error.type === INLINE_SIGN_IN_REQUIRED) {
            authorizationFailures.push(error);
          }
          throw error;
        }
      },
      async runSandboxTool(input) {
        const result = await activities.runSandboxTool(input);
        if ((input.input as { behavior?: string }).behavior === "plain") {
          ordinaryResults.set(input.agent, { input, result });
        }
        return result;
      },
    };
  });
  try {
    worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection,
      provider: new MockProviderV4({ languageModels: { mock: model } }),
    });
  } finally {
    mock.mockRestore();
  }
  running = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
  Reflect.deleteProperty(globalThis, Symbol.for("teve.test.inline-auth"));
});

const ref = (session: string) => ({ agent: "linker", session });
const read = async (
  session: string, text: string, respond?: (asked: AskedSignIn) => unknown, authenticated = true, agent = "linker",
) => {
  const events: SessionOutput[] = [];
  for await (const event of sendMessage(client, { agent, session, text, ...(authenticated && { auth: caller(session) }) })) {
    events.push(event);
    if (event.type === "signin.asked") await respond?.(event);
  }
  expect(JSON.stringify(events)).not.toContain(secret);
  expect(JSON.stringify(events)).not.toContain(revoked);
  return events;
};
const send = (session: string, behavior: string, respond?: (asked: AskedSignIn) => unknown) =>
  read(session, `call ${JSON.stringify({ behavior })}`, respond);
const back = (asked: AskedSignIn, query = "code=good") => callback(new Request(`${asked.callbackUrl}?${query}`));
const only = (events: SessionOutput[], type: SessionOutput["type"]) => events.filter((event) => event.type === type);

test("a new workflow preserves a plain result from an old activity worker", async () => {
  const result = await send("old-activity", "legacy-result");
  expect(only(result, "tool.result")).toMatchObject([{
    output: { output: { temp: 20 }, error: "a field in the tool's data" },
  }]);
});

test("ordinary results keep the raw value or the existing sandbox envelope", async () => {
  const output = { output: "user data", inlineAuthResult: "v2", error: "also user data" };
  for (const agent of ["linker", "sandboxed"]) {
    expect(registry.get(agent).manifest).not.toHaveProperty("inlineToolAuth");
    const result = await read("ordinary", 'call {"behavior":"plain"}', undefined, true, agent);
    expect(only(result, "tool.result")).toMatchObject([{ output }]);
    const wire = ordinaryResults.get(agent);
    expect(wire).toEqual({
      input: expect.objectContaining({ agent, tool: "authorized" }),
      result: agent === "sandboxed" ? { output } : output,
    });
    expect(wire).not.toHaveProperty("input.inlineAuthMode");
  }
});

test("redacting a resolved token preserves an application's non-retryable failure", async () => {
  const result = await send("non-retryable", "non-retryable");
  const serialized = JSON.stringify(result);
  expect(serialized).toContain("The tool failed after resolving a credential.");
  expect(entries.filter(({ behavior }) => behavior === "non-retryable")).toHaveLength(1);
});

test("an app token is cached per call and a credential in a tool result is refused", async () => {
  const before = staticCalls;
  const use = await send("static", "static");
  expect(only(use, "signin.asked")).toHaveLength(0);
  expect(only(use, "tool.result")).toEqual([expect.objectContaining({ output: { matched: true, subject: "app" } })]);
  expect(staticCalls - before).toBe(1);
  expect(only(await send("leak", "leak"), "tool.error")).toMatchObject([{ message: expect.stringContaining("credential") }]);
});

test("reuses the callback route and re-enters the same call with its original caller", async () => {
  const failuresBefore = authorizationFailures.length;
  const events = await send("authorized", "normal", async (asked) => {
    expect(await getTurnState(client, ref("authorized"))).toEqual({
      status: "paused", turnId: "turn_0", caller: { type: "user", id: "authorized" }, waitingOn: ["sign_in"],
    });
    expect(authorizationFailures.slice(failuresBefore)).toMatchObject([{
      type: INLINE_SIGN_IN_REQUIRED, nonRetryable: true,
      details: [{ name: expect.stringMatching(/^teve__inline_/), revision: expect.any(String), binding: expect.any(String) }],
    }]);
    const forged = asked.callbackUrl.replace(/(teve__inline_)[a-f0-9]{64}/, `$1${"f".repeat(64)}`);
    expect((await callback(new Request(`${forged}?code=good`)))?.status).toBe(404);
    expect((await callback(new Request(asked.callbackUrl, {
      method: "POST", body: "code=" + "X".repeat(34_000), headers: { "content-type": "application/x-www-form-urlencoded" },
    })))?.status).toBe(413);
    expect((await back({ ...asked, callbackUrl: asked.callbackUrl + "bad-nonce" }))?.status).toBe(404);
    expect(await registry.load()).toEqual([]);
    expect((await back(asked))?.status).toBe(200);
    expect((await back(asked))?.status).toBe(404);
  });
  expect(events.map(({ type }) => type).filter((type) => type !== "text.delta")).toEqual([
    "message.user", "tool.call", "signin.asked", "signin.settled", "tool.result", "turn.end",
  ]);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  const invocations = entries.filter(({ sender }) => sender === "authorized");
  expect(invocations).toHaveLength(3);
  expect(new Set(invocations.map(({ callId }) => callId)).size).toBe(1);
  expect(exchanges.filter(({ principalId }) => principalId === "authorized")).toHaveLength(1);
  const history = await client.workflow.getHandle(sessionWorkflowId(ref("authorized"))).fetchHistory();
  const scan = (value: unknown): void => {
    if (value instanceof Uint8Array) expect(Buffer.from(value).toString("utf8")).not.toContain(secret);
    else if (value && typeof value === "object") Object.values(value).forEach(scan);
  };
  scan(history);
  if (process.env.TEVE_RECORD_AUTH_HISTORY === "1") {
    writeFileSync(new URL("./fixtures/histories/t8-with-auth.json", import.meta.url), historyToJSON(history));
  }
});

test("a sandboxed tool re-enters the same call after inline sign-in", async () => {
  const events = await read("sandbox-auth", 'call {"behavior":"sandbox"}', async (asked) => {
    expect((await back(asked))?.status).toBe(200);
  }, true, "sandboxed");
  expect(only(events, "signin.asked")).toHaveLength(1);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  expect(only(events, "tool.result")).toMatchObject([{ output: { ok: true } }]);
  const phases = entries.filter(({ sender }) => sender === "sandbox-auth");
  expect(phases).toHaveLength(3);
  expect(new Set(phases.map(({ callId }) => callId)).size).toBe(1);
});

test("parallel tools share one challenge and each publishes one terminal result", async () => {
  const events = await read("siblings", "call parallel", back);
  expect(only(events, "tool.call")).toHaveLength(2);
  expect(only(events, "signin.asked")).toHaveLength(1);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  expect(only(events, "tool.result")).toHaveLength(2);
  expect(starts.filter(({ principalId }) => principalId === "siblings")).toHaveLength(1);
});

test("a question and distinct inline sign-ins serialize without hiding a prompt", async () => {
  const session = "question-and-sign-ins";
  const first = await read(session, "call prompt-mix");
  const question = first.find((event) => event.type === "question.asked")!;
  expect(question).toBeDefined();
  expect(starts.filter(({ principalId }) => principalId === session)).toHaveLength(0);
  const seen: SessionOutput[] = [];
  for await (const event of answerQuestion(client, {
    ...ref(session), callId: question.callId, answer: "Red",
  })) {
    seen.push(event);
    if (event.type === "signin.asked") expect((await back(event))?.status).toBe(200);
  }
  expect(only(seen, "signin.asked").map((event) => (event as AskedSignIn).displayName).sort()).toEqual(["first", "second"]);
  expect(only(seen, "signin.settled")).toMatchObject([{ outcome: "accepted" }, { outcome: "accepted" }]);
  expect(only(seen, "tool.result").filter((event) => event.type === "tool.result" && event.tool === "authorized")).toHaveLength(2);
  expect(seen.at(-1)).toMatchObject({ type: "turn.end" });
});

test("independent providers use separate challenges within one logical tool call", async () => {
  const events = await send("two-keys", "two", back);
  expect(only(events, "signin.asked")).toMatchObject([{ displayName: "first" }, { displayName: "second" }]);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }, { outcome: "accepted" }]);
  expect(only(events, "tool.result")).toHaveLength(1);
  expect(exchanges.filter(({ principalId }) => principalId === "two-keys").map(({ key }) => key)).toEqual(["first", "second"]);
});

test("revocation skips the rejected request in the challenge phase", async () => {
  granted.set(slot("revoked", "first"), revoked);
  const before = rejected.length;
  const events = await send("revoked", "normal", back);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  expect(only(events, "tool.result")).toHaveLength(1);
  expect(rejected.length - before).toBe(1);
  const again = await send("revoked-again", "reject", back);
  expect(only(again, "signin.asked")).toHaveLength(1);
  expect(only(again, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  expect(only(again, "tool.error")).toMatchObject([{ message: expect.stringContaining("rejected") }]);
});

test("a successful exchange settles before a separate business failure", async () => {
  const events = await send("business", "business", back);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
  expect(only(events, "tool.error")).toMatchObject([{ message: "The tool failed after resolving a credential." }]);
  expect(only(events, "tool.result")).toHaveLength(0);
});

test("denied, invalid and expired callbacks each terminate the attempt", async () => {
  const denied = await send("denied", "normal", (asked) => back(asked, "error=access_denied"));
  expect(only(denied, "signin.settled")).toMatchObject([{ outcome: "declined" }]);
  expect(exchanges.filter(({ principalId }) => principalId === "denied")).toHaveLength(0);
  const invalid = await send("invalid", "normal", (asked) => back(asked, "code=bad"));
  expect(only(invalid, "signin.settled")).toMatchObject([{ outcome: "failed", reason: "exchange_failed" }]);
  challengeMs = 500;
  try {
    const expired = await send("expired", "normal");
    expect(only(expired, "signin.settled")).toMatchObject([{ outcome: "expired" }]);
  } finally {
    challengeMs = undefined;
  }
});

test("a new message withdraws sign-in and a turn cancel invalidates its callback", async () => {
  let next: Promise<SessionOutput[]> | undefined;
  const withdrawn = await send("withdrawn", "normal", () => { next = read("withdrawn", "never mind"); });
  await next;
  expect(only(withdrawn, "signin.settled")).toMatchObject([{ outcome: "withdrawn", reason: "superseded-by-message" }]);
  const cancelled = await send("cancelled", "normal", async (asked) => {
    await cancelTurn(client, ref("cancelled"));
    expect((await back(asked))?.status).toBe(404);
  });
  expect(only(cancelled, "signin.settled")).toMatchObject([{ outcome: "withdrawn", reason: "cancelled" }]);
  expect(only(cancelled, "turn.cancelled")).toHaveLength(1);
});

test("cancellation during the challenge phase settles the turn without publishing a challenge", async () => {
  let sawStart!: () => void;
  const started = new Promise<void>((resolve) => { sawStart = resolve; });
  cancellingStart = sawStart;
  try {
    const turn = send("cancel-start", "normal");
    await started;
    await cancelTurn(client, ref("cancel-start"));
    const events = await turn;
    expect(only(events, "signin.asked")).toHaveLength(0);
    expect(only(events, "turn.cancelled")).toHaveLength(1);
  } finally {
    cancellingStart = undefined;
  }
});

test("an ambiguous resume activity timeout never exchanges the same callback twice", async () => {
  const events = await send("ambiguous", "ambiguous", back);
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "failed" }]);
  expect(only(events, "tool.error")).toMatchObject([{ message: expect.stringContaining("could not be confirmed") }]);
  expect(exchanges.filter(({ principalId }) => principalId === "ambiguous")).toHaveLength(1);
});

test("a changed tool definition fails before exchanging an outstanding callback", async () => {
  const events = await send("changed", "normal", async (asked) => {
    appendFileSync(toolPath, '\nexport const revision = "another build";\n');
    expect(await registry.load()).toEqual([]);
    await back(asked);
  });
  expect(only(events, "signin.settled")).toMatchObject([{ outcome: "failed" }]);
  expect(only(events, "tool.error")).toMatchObject([{ message: expect.stringContaining("definition changed") }]);
  expect(exchanges.filter(({ principalId }) => principalId === "changed")).toHaveLength(0);
});

test("an opted-in sign-in can resume after a deploy only if the offered tool is unchanged", async () => {
  const agent = path.join(root, "agents/linker/agent.ts");
  const instructions = path.join(root, "agents/linker/instructions.md");
  const originalAgent = readFileSync(agent);
  const originalInstructions = readFileSync(instructions);
  const originalTool = readFileSync(toolPath);
  try {
    writeFileSync(agent, 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "mock", dynamicDefinitions: "turn" });');
    expect(await registry.load()).toEqual([]);

    const unchanged = await send("offered-unchanged", "normal", async (asked) => {
      appendFileSync(instructions, "\nInstructions changed while waiting for sign-in.\n");
      expect(await registry.load()).toEqual([]);
      expect((await back(asked))?.status).toBe(200);
    });
    expect(only(unchanged, "signin.settled")).toMatchObject([{ outcome: "accepted" }]);
    expect(only(unchanged, "tool.result")).toHaveLength(1);
    expect(exchanges.filter(({ principalId }) => principalId === "offered-unchanged")).toHaveLength(1);

    const changed = await send("offered-changed", "normal", async (asked) => {
      appendFileSync(toolPath, '\nexport const changedWhileSigningIn = true;\n');
      expect(await registry.load()).toEqual([]);
      expect((await back(asked))?.status).toBe(200);
    });
    expect(only(changed, "signin.settled")).toMatchObject([{ outcome: "failed" }]);
    expect(only(changed, "tool.error")).toMatchObject([{ message: expect.stringContaining("changed since it was offered") }]);
    expect(exchanges.filter(({ principalId }) => principalId === "offered-changed")).toHaveLength(0);
  } finally {
    writeFileSync(agent, originalAgent);
    writeFileSync(instructions, originalInstructions);
    writeFileSync(toolPath, originalTool);
    expect(await registry.load()).toEqual([]);
  }
});

test.each([false, true])("approval precedes sign-in and the approved tool survives only an unchanged offer (change tool: %s)", async (changed) => {
  const agent = path.join(root, "agents/linker/agent.ts");
  const instructions = path.join(root, "agents/linker/instructions.md");
  const originalAgent = readFileSync(agent);
  const originalInstructions = readFileSync(instructions);
  const originalTool = readFileSync(toolPath);
  const session = changed ? "approved-then-changed" : "approved-then-sign-in";
  const auth = caller(session);
  const sessionRef = ref(session);
  const first: SessionOutput[] = [];
  try {
    writeFileSync(agent, 'export default { model: "mock", dynamicDefinitions: "turn", approval: () => "user-approval" };');
    expect(await registry.load()).toEqual([]);
    for await (const event of sendMessage(client, {
      ...sessionRef, auth, approvals: true, text: 'call {"behavior":"approved"}',
    })) first.push(event);
    expect(first.at(-1)?.type).toBe("turn.paused");
    expect(entries.filter(({ sender }) => sender === session)).toHaveLength(0);
    expect(starts.filter(({ principalId }) => principalId === session)).toHaveLength(0);
    const [approval] = await pendingInteractions(client, sessionRef, auth);
    const offset = await sessionStreamOffset(client, sessionRef);
    await respond(client, { ...sessionRef, auth, answers: [{ interactionId: approval!.interactionId, optionId: "approve" }] });
    const rest: SessionOutput[] = [];
    for await (const event of streamTurn(client, sessionRef, offset)) {
      rest.push(event);
      if (event.type === "signin.asked") {
        expect(rest.findIndex(({ type }) => type === "call.started")).toBeLessThan(rest.length - 1);
        if (changed) appendFileSync(toolPath, "\nexport const deployedAfterApproval = true;\n");
        else appendFileSync(instructions, "\nInstructions changed after approval.\n");
        expect(await registry.load()).toEqual([]);
        expect((await back(event))?.status).toBe(200);
      }
    }
    expect(only(rest, "call.started")).toHaveLength(1);
    expect(only(rest, "interaction.opened")).toHaveLength(0);
    if (changed) {
      expect(only(rest, "tool.error")).toMatchObject([{ message: expect.stringContaining("changed since it was offered") }]);
      expect(exchanges.filter(({ principalId }) => principalId === session)).toHaveLength(0);
    } else {
      expect(only(rest, "tool.result")).toMatchObject([{ output: { ok: true, responder: auth.principalId } }]);
      expect(exchanges.filter(({ principalId }) => principalId === session)).toHaveLength(1);
    }
  } finally {
    writeFileSync(agent, originalAgent);
    writeFileSync(instructions, originalInstructions);
    writeFileSync(toolPath, originalTool);
    expect(await registry.load()).toEqual([]);
  }
});

test("a scheduled turn cannot start an interactive sign-in", async () => {
  const handle = await client.workflow.start(SESSION_WORKFLOW, {
    taskQueue: DEFAULT_TASK_QUEUE, workflowId: sessionWorkflowId(ref("scheduled")), args: [{ agent: "linker" }],
  });
  const message: MessageInput = {
    id: "scheduled-message", text: "call {}", auth: caller("scheduled"), schedule: { definition: "daily" },
  };
  const turn = await handle.executeUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, { args: [message] });
  expect(turn).toMatchObject({ type: "reply" });
  const events = await handle.query<EventsPage, [number]>(EVENTS_QUERY, 0);
  expect(events.events.map(([, event]) => event)).toContainEqual(expect.objectContaining({
    type: "tool.error", message: expect.stringContaining("scheduled session"),
  }));
  expect(starts.filter(({ principalId }) => principalId === "scheduled")).toHaveLength(0);
});

test("user authorization requires a caller and Claude Code refuses an interactive challenge", async () => {
  const events = await read("anonymous", "call {}", undefined, false);
  expect(only(events, "signin.asked")).toHaveLength(0);
  expect(only(events, "tool.error")).toMatchObject([{ message: expect.stringContaining("authenticated user") }]);

  const auth = inlineToolAuthorization({
    agent: "a", tool: "auth", callId: "call", revision: "rev", interactive: true, claude: true,
    caller: { sessionId: "session", turnId: "turn", auth: caller("claude") },
  });
  await expect(auth.getToken(providers.first)).rejects.toThrow(/Claude Code.*cannot start interactive/);
  expect(await auth.interrupted()).not.toHaveProperty("inlineAuth");
  const cached = inlineToolAuthorization({
    agent: "a", tool: "auth", callId: "second-call", revision: "rev", interactive: true, claude: true,
    caller: { sessionId: "session", turnId: "turn", auth: caller("claude") },
  });
  await expect(cached.getToken(providers.static)).resolves.toMatchObject({ token: secret });
});

test("steered model calls hold the original caller's user credentials while allowing app tokens", async () => {
  const identifiedSteer = inlineToolAuthorization({
    agent: "a", tool: "auth", callId: "steered-1", revision: "rev", interactive: true, claude: false,
    caller: { sessionId: "session", turnId: "turn", auth: caller("alice"), steeredBy: [caller("bob")] },
  });
  await expect(withModelCall(() => identifiedSteer.getToken(providers.first))).rejects.toThrow(/Another person's message joined this turn/);
  expect(await identifiedSteer.interrupted()).toMatchObject({ error: expect.stringContaining("Another person's message joined this turn") });

  const unidentifiedSteer = inlineToolAuthorization({
    agent: "a", tool: "auth", callId: "steered-2", revision: "rev", interactive: true, claude: false,
    caller: { sessionId: "session", turnId: "turn", auth: caller("alice"), steeredByUnidentified: true },
  });
  await expect(withModelCall(() => unidentifiedSteer.getToken(providers.first))).rejects.toThrow(/Another person's message joined this turn/);

  const appTokenSteered = inlineToolAuthorization({
    agent: "a", tool: "auth", callId: "steered-3", revision: "rev", interactive: true, claude: false,
    caller: { sessionId: "session", turnId: "turn", auth: caller("alice"), steeredByUnidentified: true },
  });
  await expect(withModelCall(() => appTokenSteered.getToken(providers.static))).resolves.toMatchObject({ token: secret });
});
