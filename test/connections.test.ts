import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { serveChannels } from "../src/channels/server.js";
import {
  type AskedSignIn, cancelTurn, pendingInteractions, respond, type SessionOutput,
  sendMessage, sessionStreamOffset, sessionWorkflowId, streamTurn,
} from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { EVENTS_QUERY, type EventsPage } from "../src/types.js";
import {
  ConnectionAuthorizationFailedError,
  ConnectionAuthorizationRequiredError,
  type InteractiveAuthorizationDefinition,
} from "../src/connections/index.js";
import { Client as EveClient, conversationOf } from "../src/vendor/eve/client/index.js";
import { AgentRegistry, createChannelHandler, createConnectionCallbackRoutes, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { startMcpServer } from "./mcp-server.js";
import { createMockProvider } from "./mock-model.js";

const mock = createMockProvider();
const tokens = new Set<string>();
let mcp: Awaited<ReturnType<typeof startMcpServer>>;
let root: string;
let registry: AgentRegistry;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let callbackRoute: ReturnType<typeof createConnectionCallbackRoutes>;

type Auth = Omit<InteractiveAuthorizationDefinition<{ verifier: string }>, "principalType">;
type Started = Parameters<Auth["startAuthorization"]>[0];

const provider = {
  issued: new Map<string, string>(),
  started: [] as Started[],
  completed: [] as Parameters<Auth["completeAuthorization"]>[0][],
  challengeMs: undefined as number | undefined,
  nextToken: "secret-token-1",
};

const auth: Auth = {
  async getToken({ principal }) {
    const token = principal.type === "user" ? provider.issued.get(principal.id) : undefined;
    if (token === undefined) throw new ConnectionAuthorizationRequiredError("tracker");
    return { token };
  },
  async startAuthorization(options) {
    provider.started.push(options);
    return {
      challenge: {
        url: `https://idp.test/authorize?redirect_uri=${encodeURIComponent(options.callbackUrl)}`,
        userCode: "WDJB-MJHT",
        displayName: "Tracker",
        ...(provider.challengeMs !== undefined && {
          expiresAt: new Date(Date.now() + provider.challengeMs).toISOString(),
        }),
      },
      resume: { verifier: "verifier-1" },
    };
  },
  async completeAuthorization(options) {
    provider.completed.push(options);
    if (options.callback.params.code !== "good" || options.resume?.verifier !== "verifier-1") {
      throw new ConnectionAuthorizationFailedError("tracker", {
        message: "The provider refused the code.",
        reason: "invalid_grant",
        retryable: false,
      });
    }
    if (options.principal.type === "user") provider.issued.set(options.principal.id, provider.nextToken);
    return { token: provider.nextToken };
  },
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  mcp = await startMcpServer(tokens);
  process.env.TEVE_TEST_MCP_URL = mcp.url;
  process.env.TEVE_DEV = "1";
  Object.assign(globalThis, { [Symbol.for("teve.test.fake-auth")]: auth });

  root = copyFixture("connections");
  mkdirSync(path.join(root, "agents/linker/channels"), { recursive: true });
  cpSync(path.join(import.meta.dirname, "fixtures/channels/a2a.ts"), path.join(root, "agents/linker/channels/a2a.ts"));
  registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  registry.publicUrl = "http://127.0.0.1:3999";
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  callbackRoute = createConnectionCallbackRoutes({ client });
});

afterAll(async () => {
  worker.shutdown();
  await running;
  await environment.teardown();
  await mcp.close();
  rmSync(root, { recursive: true, force: true });
  delete process.env.TEVE_DEV;
  delete process.env.TEVE_TEST_MCP_URL;
});

beforeEach(() => {
  tokens.clear();
  tokens.add("secret-token-1");
  provider.issued.clear();
  provider.started.length = 0;
  provider.completed.length = 0;
  provider.challengeMs = undefined;
  provider.nextToken = "secret-token-1";
  mcp.requests.length = 0;
});

type Event = Exclude<SessionOutput, { type: "text.delta" }>;

async function turn(
  session: string,
  text: string,
  onSignIn?: (asked: AskedSignIn) => unknown,
  auth?: Parameters<typeof sendMessage>[1]["auth"]
): Promise<Event[]> {
  const events: Event[] = [];
  for await (const output of sendMessage(client, { agent: "linker", session, text, auth })) {
    if (output.type === "text.delta") continue;
    events.push(output);
    if (output.type === "signin.asked") await onSignIn?.(output);
  }
  return events;
}

const comeBack = (asked: AskedSignIn, query: string) => callbackRoute(new Request(`${asked.callbackUrl}?${query}`));

const callTool = (name: string, input: unknown = {}) => `call teve__tool ${JSON.stringify({ name, input })}`;
const of = <T extends Event["type"]>(events: Event[], type: T) =>
  events.filter((event): event is Extract<Event, { type: T }> => event.type === type);

async function historyText(session: string): Promise<string> {
  const history = await client.workflow.getHandle(sessionWorkflowId({ agent: "linker", session })).fetchHistory();
  const texts: string[] = [];
  const walk = (value: unknown) => {
    if (value instanceof Uint8Array) texts.push(Buffer.from(value).toString("utf8"));
    else if (typeof value === "string") texts.push(value);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(walk);
  };
  walk(history);
  return texts.join("\n");
}

test("an agent with a connection gets the two catalog tools and a list of its connections", () => {
  const { manifest, connections } = registry.get("linker");
  expect(connections.map((connection) => connection.connectionName)).toEqual(["tracker"]);
  expect(manifest.tools.map((tool) => tool.name)).toEqual(["teve__search", "teve__tool", "get_time"]);
  expect(manifest.tools[0]).toMatchObject({ connection: true, retries: 0 });
  expect(manifest.instructions).toContain("- tracker: The team's issue tracker.");
});

test("a search before the sign-in returns the connection as the tool that signs in", async () => {
  const events = await turn("search-first", 'call teve__search {"query":"tracker__"}');

  expect(of(events, "signin.asked")).toEqual([]);
  expect(of(events, "tool.result")[0]?.output).toMatchObject({
    results: [{ tool: "tracker", description: "Sign in to use the Tracker tools: The team's issue tracker." }],
  });
});

test("discovering lazy MCP tools does not make their names or their sign-in directly callable", async () => {
  const session = "lazy-mcp-direct";
  const sender = { authenticator: "app", principalType: "user", principalId: "ada", attributes: {} };
  provider.issued.set("ada", "secret-token-1");
  const found = await turn(session, 'call teve__search {"query":"tracker__"}', undefined, sender);
  expect(of(found, "tool.result")[0]?.output).toMatchObject({
    results: expect.arrayContaining([expect.objectContaining({ tool: "tracker__list_issues" })]),
  });
  const requests = mcp.requests.length;
  for (const name of ["tracker__list_issues", "list_issues", "tracker"]) {
    const result = await turn(session, `call ${name} {"team":"TEV"}`, undefined, sender);
    expect(result.at(-1)).toMatchObject({ type: "turn.end", text: expect.stringContaining("AI_NoSuchToolError") });
    expect(of(result, "signin.asked")).toEqual([]);
  }
  expect(mcp.requests).toHaveLength(requests);
});

test("a tool call waits for the sign-in, and runs with the token after the callback", async () => {
  let response: Response | undefined;
  const events = await turn("sign-in", callTool("tracker__list_issues", { team: "TEV" }), async (asked) => {
    response = await comeBack(asked, "code=good&state=abc");
  });

  const [asked] = of(events, "signin.asked");
  expect(asked).toMatchObject({
    tool: "teve__tool",
    name: "tracker",
    displayName: "Tracker",
    userCode: "WDJB-MJHT",
    principal: { type: "user", issuer: "local-dev" },
  });
  expect(asked?.url).toContain("https://idp.test/authorize");
  expect(asked?.callbackUrl).toMatch(
    new RegExp(`^http://127\\.0\\.0\\.1:3999/eve/v1/connections/tracker/callback/${asked?.attemptId}/`)
  );
  expect(provider.started[0]?.callbackUrl).toBe(asked?.callbackUrl);

  expect(response?.status).toBe(200);
  expect(await response?.text()).toContain("Sign-in response received");
  expect(provider.completed[0]).toMatchObject({
    callbackUrl: asked?.callbackUrl,
    resume: { verifier: "verifier-1" },
    callback: { method: "GET", params: { code: "good", state: "abc" } },
  });

  expect(events.map((event) => event.type)).toEqual([
    "message.user",
    "tool.call",
    "signin.asked",
    "signin.settled",
    "tool.result",
    "turn.end",
  ]);
  expect(of(events, "signin.settled")[0]).toMatchObject({ attemptId: asked?.attemptId, outcome: "accepted" });
  expect(of(events, "tool.result")[0]?.output).toEqual({ team: "TEV", issues: ["TEV-1", "TEV-2"] });

  expect(mcp.requests.at(-1)).toMatchObject({ method: "tools/call", authorization: "Bearer secret-token-1" });
  expect(await historyText("sign-in")).not.toContain("secret-token");
  expect(JSON.stringify(events)).not.toContain("secret-token");
});

test("after a sign-in, the search lists the connection's tools and a call needs no second sign-in", async () => {
  await turn("signed-in", callTool("tracker"), (asked) => comeBack(asked, "code=good"));

  const search = await turn("signed-in", 'call teve__search {"query":"create an issue"}');
  const found = of(search, "tool.result")[0]?.output as { results: unknown[]; searched: number };
  expect(found.searched).toBe(2);
  expect(found.results[0]).toEqual({
    tool: "tracker__create_issue",
    description: "Creates an issue.",
    signature: "tracker__create_issue(input: { title: string }): Promise<unknown>",
  });

  const call = await turn("signed-in", callTool("tracker__create_issue", { title: "Fix the build" }));
  expect(of(call, "signin.asked")).toEqual([]);
  expect(of(call, "tool.result")[0]?.output).toBe("Created Fix the build.");
});

test("the sign-in tool says that the person signed in", async () => {
  const events = await turn("connect", callTool("tracker"), (asked) => comeBack(asked, "code=good"));

  expect(of(events, "tool.result")[0]?.output).toBe(
    'Signed in to Tracker. Find the Tracker tools with teve__search({ query: "tracker__" }).'
  );
});

test("the callback route refuses a callback that no sign-in waits for", async () => {
  const responses: Response[] = [];
  await turn("callbacks", callTool("tracker"), async (asked) => {
    const url = new URL(asked.callbackUrl);
    const wrongNonce = `${url.origin}${url.pathname.replace(/\.[^.]+$/, ".00000000-0000-4000-8000-000000000000")}`;
    responses.push((await callbackRoute(new Request(`${wrongNonce}?code=good`))) as Response);
    responses.push((await comeBack(asked, "code=good")) as Response);
    responses.push((await comeBack(asked, "code=good")) as Response);
  });

  expect(responses.map((response) => response.status)).toEqual([404, 200, 404]);
  expect(await responses[0]?.json()).toEqual({ error: "Connection callback not pending.", ok: false });
  expect(provider.completed).toHaveLength(1);
  expect(await callbackRoute(new Request("http://127.0.0.1:3999/eve/v1/session"))).toBeUndefined();
});

test("a sign-in that the provider refuses fails the call, and the turn does not ask again", async () => {
  const first = await turn("refused", callTool("tracker__list_issues", { team: "TEV" }), (asked) =>
    comeBack(asked, "code=bad")
  );

  expect(of(first, "signin.settled")[0]).toMatchObject({ outcome: "failed", reason: "invalid_grant" });
  expect(of(first, "tool.error")[0]?.message).toBe("The provider refused the code.");
  expect(mcp.requests.every((request) => request.authorization === undefined)).toBe(true);

  const second = await turn("refused", callTool("tracker"), (asked) => comeBack(asked, "code=good"));
  expect(of(second, "signin.settled")[0]).toMatchObject({ outcome: "accepted" });
});

test("a person who declines ends the sign-in as declined", async () => {
  const events = await turn("declined", callTool("tracker"), (asked) => comeBack(asked, "error=access_denied"));

  expect(of(events, "signin.settled")[0]).toMatchObject({ outcome: "declined", reason: "access_denied" });
  expect(of(events, "tool.error")[0]?.message).toBe('Sign-in to "tracker" was declined.');
  expect(provider.completed).toEqual([]);
});

test("a token that the server rejects right after the sign-in fails the call", async () => {
  provider.nextToken = "secret-token-unknown";
  const events = await turn("rejected", callTool("tracker"), (asked) => comeBack(asked, "code=good"));

  expect(of(events, "signin.asked")).toHaveLength(1);
  expect(of(events, "tool.error")[0]?.message).toBe(
    'Authorization failed for "tracker": the service rejected the token immediately after authorization.'
  );
});

test("a message that arrives during the wait withdraws the sign-in", async () => {
  let second: Promise<Event[]> | undefined;
  const events = await turn("withdrawn", callTool("tracker"), () => {
    second = turn("withdrawn", "never mind");
  });
  await second;

  expect(of(events, "signin.settled")[0]).toMatchObject({ outcome: "withdrawn", reason: "superseded-by-message" });
  expect(of(events, "tool.error")[0]?.message).toContain("ended without being completed in this turn");
});

test("a challenge that expires ends the wait", async () => {
  provider.challengeMs = 1_500;
  const events = await turn("expired", callTool("tracker"));

  expect(of(events, "signin.asked")[0]?.expiresAt).toBeDefined();
  expect(of(events, "signin.settled")[0]).toMatchObject({ outcome: "expired" });
  expect(of(events, "tool.error")[0]?.message).toContain("ended without being completed in this turn");
});

test("outside `teve dev`, a message with no sender cannot use a connection of a user", async () => {
  delete process.env.TEVE_DEV;
  try {
    const events = await turn("no-sender", callTool("tracker"));

    expect(of(events, "signin.asked")).toEqual([]);
    expect(of(events, "tool.error")[0]?.message).toContain('Connection "tracker" is user-scoped');
  } finally {
    process.env.TEVE_DEV = "1";
  }
});

test("outside `teve dev`, a message that names its sender signs in that person", async () => {
  delete process.env.TEVE_DEV;
  const sender = { attributes: {}, authenticator: "app", issuer: "app.test", principalId: "ada", principalType: "user" };
  try {
    const events = await turn("sender", callTool("tracker"), (asked) => comeBack(asked, "code=good"), sender);
    expect(of(events, "signin.asked")[0]).toMatchObject({ principal: { type: "user", id: "ada", issuer: "app.test" } });
    expect(provider.issued.get("ada")).toBe("secret-token-1");

    const again = await turn("sender", callTool("tracker__list_issues", { team: "TEV" }), undefined, sender);
    expect(of(again, "signin.asked")).toEqual([]);
    expect(of(again, "tool.result")[0]?.output).toEqual({ team: "TEV", issues: ["TEV-1", "TEV-2"] });
    const other = await turn("sender", callTool("tracker"), (asked) => comeBack(asked, "code=good"), {
      ...sender,
      principalId: "grace",
    });
    expect(of(other, "signin.asked")[0]).toMatchObject({ principal: { type: "user", id: "grace" } });
  } finally {
    process.env.TEVE_DEV = "1";
  }
});

test("without a public URL, the sign-in fails with the reason", async () => {
  registry.publicUrl = undefined;
  try {
    const events = await turn("no-url", callTool("tracker"));

    expect(of(events, "signin.asked")).toEqual([]);
    expect(of(events, "tool.error")[0]?.message).toContain("Set TEVE_PUBLIC_URL");
  } finally {
    registry.publicUrl = "http://127.0.0.1:3999";
  }
});

test("a cancel ends a turn that waits on a sign-in, and the next turn asks for a sign-in of its own", async () => {
  const ref = { agent: "linker", session: "cancelled-sign-in" };
  let stopped: AskedSignIn | undefined;
  const events = await turn(ref.session, callTool("tracker__list_issues", { team: "TEV" }), async (asked) => {
    stopped = asked;
    expect(await cancelTurn(client, ref)).toEqual({ status: "accepted" });
  });
  expect(events.at(-1)).toMatchObject({ type: "turn.cancelled" });

  const late = await comeBack(stopped as AskedSignIn, "code=good&state=abc");
  expect(late?.status).not.toBe(200);

  const again = await turn(ref.session, callTool("tracker__list_issues", { team: "TEV" }), (asked) =>
    comeBack(asked, "code=good&state=abc")
  );
  expect(of(again, "signin.asked")[0]?.attemptId).not.toBe(stopped?.attemptId);
  expect(of(again, "signin.settled")[0]).toMatchObject({ outcome: "accepted" });
  expect(again.at(-1)).toMatchObject({ type: "turn.end" });
});

test("an A2A task that needs a sign-in is TASK_STATE_AUTH_REQUIRED, and it continues after the callback", async () => {
  const handler = createChannelHandler({ registry, client });
  interface Task {
    id: string;
    contextId: string;
    status: { state: string; message?: { parts: { text?: string }[] } };
    artifacts?: { parts: { text?: string }[] }[];
  }
  const rpc = async <T>(method: string, params: unknown) => {
    const response = await handler(
      new Request("http://127.0.0.1/eve/v1/a2a", {
        method: "POST",
        headers: { host: "127.0.0.1", "content-type": "application/json", "a2a-version": "1.0", authorization: "Bearer alice" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    );
    return (await response?.json()) as { result?: T; error?: { code: number; message: string } };
  };

  const text = callTool("tracker__list_issues", { team: "TEV" });
  const sent = await rpc<{ task: Task }>("SendMessage", {
    message: { messageId: "needs-sign-in", role: "ROLE_USER", parts: [{ text }] },
  });
  expect(sent.error).toBeUndefined();
  const task = (sent.result as { task: Task }).task;

  expect(task.status.state).toBe("TASK_STATE_AUTH_REQUIRED");
  const prompt = task.status.message?.parts[0]?.text ?? "";
  expect(prompt).toContain("https://idp.test/authorize");
  expect(prompt).toContain("WDJB-MJHT");

  const page = await client.workflow
    .getHandle(sessionWorkflowId({ agent: "linker", session: task.contextId }))
    .query<EventsPage, [number]>(EVENTS_QUERY, 0);
  const asked = page.events.map(([, event]) => event).find((event) => event.type === "signin.asked") as AskedSignIn;
  expect(asked.principalId).toBe("alice");

  expect((await comeBack(asked, "code=good&state=abc"))?.status).toBe(200);
  await expect
    .poll(async () => (await rpc<Task>("GetTask", { id: task.id })).result?.status.state, { timeout: 15_000 })
    .toBe("TASK_STATE_COMPLETED");
  const done = (await rpc<Task>("GetTask", { id: task.id })).result as Task;
  expect(done.artifacts?.[0]?.parts[0]?.text).toContain("TEV-1");
});

test("eve's browser client reads the sign-in from the session routes, as a part of the agent's message", async () => {
  const server = await serveChannels(createChannelHandler({ registry, client, devAgent: "linker" }), 0, "127.0.0.1");
  try {
    const eve = new EveClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const { session, delivery } = await eve.sessions.create({ message: callTool("tracker") });

    const kinds: string[] = [];
    for await (const event of delivery.stream()) {
      if (event.type !== "interaction.opened") continue;
      kinds.push(event.data.request.kind);
      const signIn = event.data.request.signIn;
      expect(signIn).toMatchObject({ name: "tracker", displayName: "Tracker", userCode: "WDJB-MJHT" });

      const waiting = conversationOf((await session.snapshot()).events).messages.at(-1)?.parts.find((part) => part.type === "interaction");
      expect(waiting).toMatchObject({ status: "open", request: { kind: "sign-in", signIn: { name: "tracker" } } });

      const response = await callbackRoute(new Request(`${signIn?.callbackUrl}?code=good`));
      expect(response?.status).toBe(200);
    }
    expect(kinds).toEqual(["sign-in"]);
    expect(await delivery.result()).toMatchObject({ outcome: "handled" });

    const parts = conversationOf((await session.snapshot()).events).messages.at(-1)?.parts ?? [];
    expect(parts.find((part) => part.type === "interaction")).toMatchObject({ status: "settled", outcome: "accepted" });
    expect(parts.find((part) => part.type === "tool")).toMatchObject({
      state: "completed",
      output: 'Signed in to Tracker. Find the Tracker tools with teve__search({ query: "tracker__" }).',
    });
  } finally {
    server.close();
  }
});

test("a cancel while the session waits on a sign-in ends the sign-in in eve's stream", async () => {
  const server = await serveChannels(createChannelHandler({ registry, client, devAgent: "linker" }), 0, "127.0.0.1");
  try {
    const eve = new EveClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const { session, delivery } = await eve.sessions.create({ message: callTool("tracker") });

    const settled: unknown[] = [];
    for await (const event of delivery.stream()) {
      if (event.type === "interaction.opened") await session.cancel();
      if (event.type === "interaction.settled") settled.push(event.data);
    }
    expect(settled).toMatchObject([{ outcome: "interrupted" }]);

    const parts = conversationOf((await session.snapshot()).events).messages.at(-1)?.parts ?? [];
    expect(parts.find((part) => part.type === "interaction")).toMatchObject({ status: "settled", outcome: "interrupted" });
  } finally {
    server.close();
  }
});

test("agent approval allows explicit sign-in and refuses a deferred connection tool before dispatch", async () => {
  const file = path.join(root, "agents/linker/agent.ts");
  const original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, 'export default { model: "mock", approval: () => true };');
    expect(await registry.load()).toEqual([]);
    const events = await turn("sign-in-with-approval", callTool("tracker"), (asked) => comeBack(asked, "code=good"));
    expect(of(events, "signin.settled")[0]).toMatchObject({ outcome: "accepted" });
    expect(of(events, "interaction.opened")).toEqual([]);
    const blocked = await turn("sign-in-with-approval", callTool("tracker__list_issues", { team: "TEV" }));
    expect(of(blocked, "call.settled")[0]).toMatchObject({
      outcome: "rejected", error: { code: "APPROVAL_UNAVAILABLE" },
    });
    expect(of(blocked, "signin.asked")).toEqual([]);
  } finally {
    writeFileSync(file, original);
    expect(await registry.load()).toEqual([]);
  }
});

const requester = { authenticator: "app", principalType: "user", principalId: "ada", attributes: { org: "one" } };
const writes = () => mcp.requests.filter((request) => request.method === "tools/call");

async function withConnectionPolicy(policy: string, run: () => Promise<void>, agentPolicy?: string) {
  const file = path.join(root, "agents/linker/connections/tracker.ts");
  const agentFile = path.join(root, "agents/linker/agent.ts");
  const original = readFileSync(file, "utf8");
  const originalAgent = readFileSync(agentFile, "utf8");
  const metadata = structuredClone(mcp.tools);
  try {
    writeFileSync(file, original.replace("defineMcpClientConnection({", "defineMcpClientConnection({ approval: " + policy + ","));
    if (agentPolicy) writeFileSync(agentFile, "export default { model: 'mock', approval: " + agentPolicy + " };");
    expect(await registry.load()).toEqual([]);
    provider.issued.set("ada", "secret-token-1");
    await run();
  } finally {
    mcp.tools.splice(0, mcp.tools.length, ...metadata);
    writeFileSync(file, original);
    writeFileSync(agentFile, originalAgent);
    expect(await registry.load()).toEqual([]);
  }
}

async function callProtected(session: string, name = "tracker__create_issue", input: unknown = { title: "Review" }) {
  const events: SessionOutput[] = [];
  for await (const event of sendMessage(client, {
    agent: "linker", session, approvals: true, auth: requester, text: callTool(name, input),
  })) {
    events.push(event);
    if (event.type === "signin.asked") await comeBack(event, "code=good");
  }
  return events;
}

async function decide(session: string, optionId: string, sender = requester) {
  const ref = { agent: "linker", session };
  const [pending] = await pendingInteractions(client, ref, requester);
  const offset = await sessionStreamOffset(client, ref);
  await respond(client, { ...ref, auth: sender, answers: [{ interactionId: pending!.interactionId, optionId }] });
  const events: SessionOutput[] = [];
  for await (const event of streamTurn(client, ref, offset)) events.push(event);
  return events;
}

test("MCP inspection cannot run a deferred schedule with the same prefix", async () => {
  const connection = path.join(root, "agents/linker/connections/schedule.ts");
  const schedules = path.join(root, "agents/linker/schedules");
  const fixture = path.join(import.meta.dirname, "fixtures/schedules/agents/planner/schedules/digests.ts");
  mkdirSync(schedules, { recursive: true });
  cpSync(fixture, path.join(schedules, "digests.ts"));
  writeFileSync(connection, `
    import { defineMcpClientConnection } from "@nautilusengineering/teve/connections";
    export default defineMcpClientConnection({
      url: process.env.TEVE_TEST_MCP_URL, description: "Calendar", approval: () => "denied",
    });
  `);
  try {
    expect(await registry.load()).toEqual([]);
    const name = "schedule__digests__create";
    const local = vi.spyOn(registry.get("linker").deferred.get(name)!.definition, "execute");
    const input = {
      name: "weekly", expression: { type: "cron", cron: "0 9 * * 5" }, payload: { topic: "Releases" },
    };
    const direct = await turn("overlapping-schedule-direct", `call ${name} ${JSON.stringify(input)}`, undefined, requester);
    expect(direct.at(-1)).toMatchObject({
      type: "turn.end", text: expect.stringContaining("matches more than one catalog entry"),
    });
    const result = await callProtected("overlapping-schedule", name, input);
    expect(local).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    expect(result).toContainEqual(expect.objectContaining({ type: "tool.error", tool: name }));
  } finally {
    rmSync(connection);
    rmSync(schedules, { recursive: true });
    expect(await registry.load()).toEqual([]);
  }
});

test("connection policy reads MCP annotations and asks about the resolved operation before tools/call", async () => {
  await withConnectionPolicy(`{
    request: ({ toolName, toolInput, toolAnnotations }) => {
      if (toolAnnotations?.readOnlyHint === true) return "approved";
      return toolAnnotations?.destructiveHint === true && toolName === "tracker__create_issue" && toolInput.title === "Review"
        ? "user-approval" : "denied";
    },
    prompt: ({ input, toolName }) => toolName + ": " + input.title + "?",
  }`, async () => {
    const session = "protected-create";
    const opening = await callProtected(session);
    expect(opening.at(-1)?.type).toBe("turn.paused");
    expect(writes()).toHaveLength(0);
    const [pending] = await pendingInteractions(client, { agent: "linker", session }, requester);
    expect(pending).toMatchObject({
      toolName: "tracker__create_issue", input: { title: "Review" },
      request: { prompt: "tracker__create_issue: Review?" },
    });
    await expect(decide(session, "approve", { ...requester, principalId: "other" })).rejects.toThrow();
    expect(writes()).toHaveLength(0);
    const done = await decide(session, "approve");
    expect(done).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "tracker__create_issue", output: "Created Review." }));
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.params).toMatchObject({ name: "create_issue", arguments: { title: "Review" } });
    const read = await callProtected(session, "tracker__list_issues", { team: "TEV" });
    expect(read).toContainEqual(expect.objectContaining({ type: "tool.result", tool: "tracker__list_issues" }));
    expect(writes()).toHaveLength(2);
    expect(await historyText(session)).not.toContain("secret-token-1");
  });
});

test("an agent-wide denial wins over the connection, and invalid arguments cannot execute", async () => {
  await withConnectionPolicy('() => "approved"', async () => {
    const denied = await callProtected("connection-denied");
    expect(denied).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "rejected" }));
    const invalid = await callProtected("connection-invalid", "tracker__list_issues", {});
    expect(invalid).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("Invalid input") }));
    expect(writes()).toHaveLength(0);
  }, '({toolName}) => toolName === "tracker__create_issue" ? "denied" : "approved"');
});

test("a declined operation and a tool changed after consent never execute", async () => {
  await withConnectionPolicy("() => true", async () => {
    await callProtected("decline-create");
    await decide("decline-create", "deny");
    expect(writes()).toHaveLength(0);
    await callProtected("changed-create");
    mcp.tools[1]!.description = "Changed after presentation";
    const after = await decide("changed-create", "approve");
    expect(after).toContainEqual(expect.objectContaining({ type: "tool.error", message: expect.stringContaining("changed") }));
    expect(writes()).toHaveLength(0);
  });
});

test("a policy can revoke access while the operation is waiting for approval", async () => {
  const access = Symbol.for("teve.test.issue-permission");
  const state = globalThis as typeof globalThis & { [access]?: boolean };
  state[access] = true;
  try {
    await withConnectionPolicy('() => globalThis[Symbol.for("teve.test.issue-permission")] ? true : "denied"', async () => {
      const opening = await callProtected("revoked-permission");
      expect(opening.at(-1)?.type).toBe("turn.paused");
      state[access] = false;
      const done = await decide("revoked-permission", "approve");
      expect(done).toContainEqual(expect.objectContaining({ type: "call.settled", outcome: "rejected" }));
      expect(writes()).toHaveLength(0);
    });
  } finally {
    delete state[access];
  }
});

test("retrying the same approval delivery does not dispatch a second operation", async () => {
  await withConnectionPolicy("() => true", async () => {
    const ref = { agent: "linker", session: "redelivery" };
    await callProtected(ref.session);
    const [pending] = await pendingInteractions(client, ref, requester);
    const offset = await sessionStreamOffset(client, ref);
    const response = {
      ...ref, auth: requester, deliveryId: "decision-1",
      answers: [{ interactionId: pending!.interactionId, optionId: "approve" }],
    };
    const receipt = await respond(client, response);
    const events = [];
    for await (const event of streamTurn(client, ref, offset)) events.push(event);
    expect(events.at(-1)?.type).toBe("turn.end");
    expect(await respond(client, response)).toEqual(receipt);
    expect(writes()).toHaveLength(1);
  });
});

test("a separate reviewer can approve after sign-in without becoming the MCP caller", async () => {
  await withConnectionPolicy(`{
    request: () => true,
    response: ({ request, response }) => response.principal.principalId === "reviewer" &&
      request.toolName === "tracker__create_issue" && request.toolInput.title === "Review"
        ? { status: "allowed" } : { status: "rejected", reason: "Not authorized" },
  }`, async () => {
    provider.issued.clear();
    const session = "signin-review";
    const events = await callProtected(session);
    expect(events).toContainEqual(expect.objectContaining({ type: "signin.settled", outcome: "accepted" }));
    expect(events.at(-1)?.type).toBe("turn.paused");
    await expect(decide(session, "approve")).rejects.toThrow();
    expect(writes()).toHaveLength(0);
    await decide(session, "approve", { ...requester, principalId: "reviewer" });
    expect(writes()).toHaveLength(1);
    expect(provider.issued.has("reviewer")).toBe(false);
  });
});

test("eve attaches approval to the resolved MCP call and keeps sign-in separate", async () => {
  await withConnectionPolicy('() => true', async () => {
    const server = await serveChannels(createChannelHandler({ registry, client, devAgent: "linker" }), 0, "127.0.0.1");
    try {
      const eve = new EveClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      const { session, delivery } = await eve.sessions.create({ message: callTool("tracker__create_issue", { title: "Test HTTP" }) });
      const kinds: string[] = [];
      let approval: string | undefined;
      for await (const event of delivery.stream()) {
        if (event.type !== "interaction.opened") continue;
        kinds.push(event.data.request.kind);
        if (event.data.request.signIn) {
          const response = await callbackRoute(new Request(`${event.data.request.signIn.callbackUrl}?code=good`));
          expect(response?.status).toBe(200);
        }
        if (event.data.request.kind === "approval") approval = event.data.interactionId;
      }
      expect(kinds).toEqual(["sign-in", "approval"]);
      expect(writes()).toHaveLength(0);
      const before = (await session.snapshot()).events;
      expect(before.filter((event) => event.type === "call.requested")).toMatchObject([{
        data: { capability: { name: "tracker__create_issue" }, input: { title: "Test HTTP" } }
      }]);
      const pending = conversationOf(before).messages.at(-1)?.parts ?? [];
      expect(pending.filter((part) => part.type === "tool")).toMatchObject([{
        name: "tracker__create_issue", input: { title: "Test HTTP" },
        interaction: { interactionId: approval, status: "open", request: { kind: "approval" } },
      }]);
      const decision = await session.respond([{ interactionId: approval!, optionId: "approve" }], { clientContext: { view: "issues" } });
      expect(await decision.result()).toMatchObject({ outcome: "applied" });
      await expect.poll(async () => (await session.snapshot()).events.at(-1)?.type, { timeout: 8000 }).toBe("turn.settled");
      const after = await session.snapshot();
      const parts = conversationOf(after.events).messages.at(-1)?.parts ?? [];
      expect(parts.filter((part) => part.type === "interaction")).toMatchObject([
        { status: "settled", outcome: "accepted", request: { kind: "sign-in" } },
      ]);
      expect(parts.filter((part) => part.type === "tool")).toMatchObject([{
        name: "tracker__create_issue", state: "completed", output: "Created Test HTTP.",
        interaction: { interactionId: approval, status: "settled", outcome: "accepted" },
      }]);
      expect(writes()).toHaveLength(1);
      expect(mock.model.doStreamCalls.at(-1)?.prompt).toContainEqual(expect.objectContaining({
        role: "user", content: [expect.objectContaining({ text: 'Client context:\n{"view":"issues"}' })],
      }));
    } finally {
      server.close();
    }
  });
}, 25_000);

test("MCP tools/list pagination discovers and calls tools beyond the first page", async () => {
  mcp.setPageSize(1);
  try {
    const beforeSignIn = mcp.requests.length;
    await turn("paginated", callTool("tracker"), (asked) => comeBack(asked, "code=good"));
    expect(mcp.requests.slice(beforeSignIn).filter((req) => req.method === "tools/list")).toMatchObject([
      { method: "tools/list" },
      { method: "tools/list", params: { cursor: "1" } },
    ]);

    const afterSignIn = mcp.requests.length;
    const search = await turn("paginated", 'call teve__search {"query":"create an issue"}');
    const found = of(search, "tool.result")[0]?.output as { results: { tool: string }[]; searched: number };
    expect(found.searched).toBe(2);
    expect(found.results[0]?.tool).toBe("tracker__create_issue");

    const call = await turn("paginated", callTool("tracker__create_issue", { title: "Paginated" }));
    expect(of(call, "tool.result")[0]?.output).toBe("Created Paginated.");

    const followUp = mcp.requests.slice(afterSignIn);
    expect(followUp.filter((req) => req.method === "initialize")).toEqual([]);
    expect(followUp.filter((req) => req.method === "tools/list")).toEqual([]);
    expect(followUp.filter((req) => req.method === "tools/call")).toHaveLength(1);
  } finally {
    mcp.setPageSize(undefined);
  }
});

test("MCP client pooling and schema caching isolate callers and sessions", async () => {
  const alice = { ...requester, principalId: "pool-alice" };
  const bob = { ...requester, principalId: "pool-bob" };
  const sendAs = async (session: string, caller: typeof requester, text: string) => {
    const events: Event[] = [];
    for await (const event of sendMessage(client, { agent: "linker", session, auth: caller, text })) {
      if (event.type !== "text.delta") events.push(event);
      if (event.type === "signin.asked") await comeBack(event, "code=good");
    }
    return events;
  };

  await sendAs("pool-s1", alice, callTool("tracker"));
  const beforeAliceCall = mcp.requests.length;
  const aliceCall = await sendAs("pool-s1", alice, callTool("tracker__create_issue", { title: "Alice" }));
  expect(of(aliceCall, "tool.result")[0]?.output).toBe("Created Alice.");
  expect(mcp.requests.slice(beforeAliceCall).filter((req) => req.method === "initialize")).toEqual([]);
  expect(mcp.requests.slice(beforeAliceCall).filter((req) => req.method === "tools/list")).toEqual([]);

  const beforeBob = mcp.requests.length;
  const bobEvents = await sendAs("pool-s1", bob, callTool("tracker__create_issue", { title: "Bob" }));
  expect(of(bobEvents, "signin.asked")).toHaveLength(1);
  expect(of(bobEvents, "tool.result")[0]?.output).toBe("Created Bob.");
  expect(mcp.requests.slice(beforeBob).filter((req) => req.method === "initialize").length).toBeGreaterThanOrEqual(1);
});
