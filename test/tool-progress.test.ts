import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { createChannelHandler } from "../src/channels/host.js";
import { serveChannels } from "../src/channels/server.js";
import { cancelTurn, sendMessage, streamTurn, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { defineTool } from "../src/define.js";
import { adapt } from "../src/sandbox/builtin-tools.js";
import { toolOutput } from "../src/tools/index.js";
import { toolLabels } from "../src/tools/labels.js";
import { toolOutputOf } from "../src/tools/progress.js";
import { Client as EveClient, SessionStore } from "../src/vendor/eve/client/index.js";
import { callPreview, calls, callState } from "../src/vendor/eve/public/events/index.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

const SECRET = "progress-secret-credential";
const mock = createMockProvider();
let root: string;
let environment: TestWorkflowEnvironment;
let client: Client;
let worker: Worker;
let running: Promise<void>;
let server: Server;
let eve: EveClient;

const tool = (body: string, extra = "") => `
  import { appendFileSync, existsSync, writeFileSync } from "node:fs";
  import { setTimeout } from "node:timers/promises";
  export default {
    description: "A tool that reports its progress.",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    ${extra}
    ${body}
  };`;

const TOOLS: Record<string, string> = {
  labeled: tool(`async *execute({ project }) {
    yield { phase: "collecting" };
    return { project, rows: 3 };
  }`, `label: {
    start: ({ project }) => "  Build\\n" + project,
    delta: ({ project }, { phase }) => project + " is " + phase,
    complete: ({ project }, { rows }) => "Built " + project + " with " + rows + " rows",
  },
  toModelOutput: ({ rows }) => ({ type: "text", value: "Rows " + rows }),`),
  bad_label: tool(`async *execute({ file }) {
    appendFileSync(file, "ran");
    yield { phase: "working" };
    return { output: "original", inlineAuthResult: "v2", error: "data" };
  }`, `retries: 2, label: {
    start(input) { input.file = "wrong"; throw new Error("bad start"); },
    delta(_input, update) { const text = update.phase; update.phase = "changed"; return text; },
    complete(_input, result) { result.output = "wrong"; throw new Error("bad completion"); },
  },`),
  label_secret: tool(`async *execute(_input, ctx) {
    await ctx.getToken({ getToken: async () => ({ token: ${JSON.stringify(SECRET)} }) });
    yield "safe";
    return "done";
  }`, `label: {
    start: () => "Fetching",
    delta: () => ${JSON.stringify(SECRET)},
    complete: () => ${JSON.stringify(Buffer.from(SECRET).toString("base64"))},
  },`),
  quiet: tool(`execute() { return "ok"; }`, "label: false,"),
  failed_label: tool(`execute() { throw new Error("failed"); }`, `label: {
    start: () => "  ",
    complete: ({ file }) => appendFileSync(file, "completed"),
  },`),
  steps: tool(`async *execute({ steps, pause = 0, result }) {
    for (const step of steps) { yield step; await setTimeout(pause); }
    if (result !== undefined) return result;
  }`),
  burst: tool(`async *execute({ count }) {
    for (let i = 1; i <= count; i++) { yield { i }; await setTimeout(5); }
    await setTimeout(1100);
    return "counted";
  }`),
  returns_null: tool(`async *execute() { yield "working"; return null; }`),
  yields_nothing: tool(`async *execute() {}`),
  throws: tool(`async *execute() { yield "before the failure"; throw new Error("The upload failed."); }`),
  retried: tool(`async *execute({ file }) {
    const again = existsSync(file);
    yield again ? "second try" : "first try";
    await setTimeout(1100);
    if (!again) { writeFileSync(file, ""); throw new Error("Try again."); }
    return "sent";
  }`, "retries: 2,"),
  hangs: tool(`async *execute({ file }, { abortSignal }) {
    try {
      yield "waiting";
      await setTimeout(600_000, undefined, { signal: abortSignal });
    } finally {
      appendFileSync(file, "cleaned up");
    }
  }`),
  large: tool(`async *execute() { yield "x".repeat(17 * 1024); yield "y".repeat(17 * 1024); yield "small"; return "done"; }`),
  circular: tool(`async *execute() { const value = {}; value.self = value; yield value; return "done"; }`),
  plain: tool(`async execute() { return { plain: true }; }`),
  leaks: tool(`async *execute(_input, ctx) {
    const { token } = await ctx.getToken({ getToken: async () => ({ token: ${JSON.stringify(SECRET)} }) });
    yield { status: "signed in with " + token };
    return "done";
  }`),
  shown: tool(`async *execute() { yield { stage: 1 }; return { full: "client only" }; }`,
    `toModelOutput: (output) => ({ type: "text", value: "Model sees " + Object.keys(output).join() }),`),
  sandboxed: tool(`async *execute(_input, ctx) {
    const sandbox = await ctx.getSandbox();
    yield "writing";
    await sandbox.writeTextFile({ path: "made.txt", content: "made" });
    yield "reading";
    return await sandbox.readTextFile({ path: "made.txt" });
  }`),
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  process.env.TEVE_DEV = "1";
  root = copyFixture("sandbox");
  for (const agent of ["fetcher", "coder"]) {
    const directory = path.join(root, "agents", agent, "agent/tools");
    mkdirSync(directory, { recursive: true });
    for (const [name, source] of Object.entries(TOOLS)) writeFileSync(path.join(directory, `${name}.ts`), source);
  }
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const cli = temporalCliPath();
  environment = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  client = environment.client;
  worker = await createTeveWorker({ root, registry, connection: environment.nativeConnection, provider: mock.provider });
  running = worker.run();
  server = await serveChannels(createChannelHandler({ registry, client, devAgent: "fetcher" }), 0, "127.0.0.1");
  eve = new EveClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});

afterAll(async () => {
  delete process.env.TEVE_DEV;
  server?.close();
  worker?.shutdown();
  await running;
  await environment?.teardown();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function collect(stream: AsyncIterable<SessionOutput>) {
  const outputs: SessionOutput[] = [];
  for await (const output of stream) outputs.push(output);
  return outputs;
}

const run = (session: string, name: string, input: unknown = {}, agent = "fetcher") =>
  collect(sendMessage(client, { agent, session, text: `call ${name} ${JSON.stringify(input)}` }));

const progressOf = (outputs: SessionOutput[]) =>
  outputs.flatMap((output) => (output.type === "call.progress" ? [output.output] : []));

const resultOf = (outputs: SessionOutput[]) =>
  outputs.find((output) => output.type === "tool.result" || output.type === "tool.error");

test.each(["fetcher", "coder"])("agent %s streams activity text separately from output", async (agent) => {
  const outputs = await run("labels", "labeled", { project: "Atlas" }, agent);
  const requested = outputs.findIndex((event) => event.type === "call.requested");
  expect(outputs[requested]).toMatchObject({
    type: "call.requested", capability: { kind: "tool", name: "labeled", label: "Build Atlas" },
  });
  const started = outputs.findIndex((event) => event.type === "call.started");
  expect(started).toBeGreaterThan(requested);
  expect(outputs.findIndex((event) => event.type === "call.progress")).toBeGreaterThan(started);
  expect(outputs.filter((event) => event.type === "call.progress")).toMatchObject([
    { output: { phase: "collecting" }, label: "Atlas is collecting" },
  ]);
  expect(resultOf(outputs)).toMatchObject({
    type: "tool.result", label: "Built Atlas with 3 rows", output: { project: "Atlas", rows: 3 },
  });
  const prompt = JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt);
  expect(prompt).toContain("Rows 3");
  expect(prompt).not.toMatch(/Built Atlas|Build Atlas|collecting/);
});

test("throwing label callbacks cannot mutate data or repeat an effect", async () => {
  const file = path.join(root, "label-effects");
  const outputs = await run("bad-label", "bad_label", { file });
  expect(readFileSync(file, "utf8")).toBe("ran");
  expect(progressOf(outputs)).toEqual([{ phase: "working" }]);
  expect(resultOf(outputs)).toMatchObject({
    type: "tool.result", label: "working", output: { output: "original", inlineAuthResult: "v2", error: "data" },
  });
});

test("credential labels retain the last safe text without failing the call", async () => {
  const outputs = await run("label-secret", "label_secret");
  expect(JSON.stringify(outputs)).not.toContain(SECRET);
  expect(JSON.stringify(outputs)).not.toContain(Buffer.from(SECRET).toString("base64"));
  expect(outputs.filter((event) => event.type === "call.progress").map((event) => event.label)).toEqual(["Fetching"]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.result", label: "Fetching", output: "done" });
});

test("no completion callback runs on failure and empty starts publish nothing", async () => {
  const file = path.join(root, "failed-label");
  const outputs = await run("failed-label", "failed_label", { file });
  expect(progressOf(outputs)).toEqual([]);
  expect(resultOf(outputs)?.type).toBe("tool.error");
  expect(existsSync(file)).toBe(false);
});

test.each([["labeled", "Built Atlas with 3 rows"], ["quiet", undefined]])("eve projects %s activity", async (name, label) => {
  const { session } = await eve.sessions.create({ message: `call ${name} ${JSON.stringify({ project: "Atlas" })}` });
  const store = new SessionStore({ session });
  void store.resume().catch(() => undefined);
  const current = () => calls(store.snapshot.view)[0];
  await expect.poll(() => current()?.state, { timeout: 15_000 }).toBe("completed");
  expect(current()).toMatchObject(label === undefined ? { hidden: true, name } : { label, name });
}, 20_000);

test.each(["fetcher", "coder"])("agent %s streams each step before the result", async (agent) => {
  const outputs = await run("steps", "steps", { steps: ["one", { step: "two" }, 3], pause: 1_100, result: "all done" }, agent);
  expect(progressOf(outputs)).toEqual(["one", { step: "two" }, 3]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.result", output: "all done" });
  const types = outputs.map(({ type }) => type);
  expect(types.lastIndexOf("call.progress")).toBeLessThan(types.indexOf("tool.result"));
  expect(types.indexOf("call.progress")).toBeGreaterThan(types.indexOf("tool.call"));
}, 20_000);

test("a tool with a sandbox reports progress and keeps its files", async () => {
  const outputs = await run("sandbox", "sandboxed", {}, "coder");
  expect(progressOf(outputs)[0]).toBe("writing");
  expect(resultOf(outputs)).toMatchObject({ type: "tool.result", output: "made" });
});

test("a burst of updates sends the first and the latest, not every one", async () => {
  const outputs = await run("burst", "burst", { count: 100 });
  const sent = progressOf(outputs) as { i: number }[];
  expect(sent[0]).toEqual({ i: 1 });
  expect(sent.at(-1)).toEqual({ i: 100 });
  expect(sent.length).toBeLessThanOrEqual(4);
  expect(resultOf(outputs)).toMatchObject({ output: "counted" });
}, 20_000);

test("repeating the same update sends it once", async () => {
  const outputs = await run("same", "steps", { steps: ["same", "same", "same"], pause: 1_050, result: 1 });
  expect(progressOf(outputs)).toEqual(["same"]);
}, 20_000);

test("the last yield is the result when the tool returns nothing, and a returned null stays null", async () => {
  expect(resultOf(await run("last", "steps", { steps: ["a", { final: true }] }))).toMatchObject({ type: "tool.result", output: { final: true } });
  expect(resultOf(await run("null", "returns_null"))).toMatchObject({ type: "tool.result", output: null });
  expect(resultOf(await run("none", "yields_nothing"))).toMatchObject({ type: "tool.result", output: null });
});

test("a tool that does not yield is unchanged", async () => {
  const outputs = await run("plain", "plain");
  expect(progressOf(outputs)).toEqual([]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.result", output: { plain: true } });
});

test("a failure after a yield keeps the progress and reports the tool's error", async () => {
  const outputs = await run("throws", "throws");
  expect(progressOf(outputs)).toEqual(["before the failure"]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.error", message: expect.stringContaining("The upload failed.") });
  expect(outputs.at(-1)).toMatchObject({ type: "turn.end" });
});

test("a retry reports its own progress and settles once", async () => {
  const outputs = await run("retried", "retried", { file: path.join(root, "retried") });
  expect(progressOf(outputs)).toEqual(["first try", "second try"]);
  expect(outputs.filter(({ type }) => type === "tool.result" || type === "tool.error")).toEqual([
    expect.objectContaining({ type: "tool.result", output: "sent" }),
  ]);
}, 30_000);

test.each(["fetcher", "coder"])("cancelling agent %s mid-step runs the tool's cleanup and the session goes on", async (agent) => {
  const ref = { agent, session: "hangs" };
  const file = path.join(root, `cleanup-${agent}`);
  const outputs: SessionOutput[] = [];
  for await (const output of sendMessage(client, { ...ref, text: `call hangs ${JSON.stringify({ file })}` })) {
    outputs.push(output);
    if (output.type === "call.progress") await cancelTurn(client, ref);
  }
  expect(progressOf(outputs)).toEqual(["waiting"]);
  expect(outputs.at(-1)?.type).toBe("turn.cancelled");
  await expect.poll(() => existsSync(file) && readFileSync(file, "utf8"), { timeout: 15_000 }).toBe("cleaned up");
  const next = await run(ref.session, "plain", {}, agent);
  expect(progressOf(next)).toEqual([]);
  expect(resultOf(next)).toMatchObject({ output: { plain: true } });
}, 30_000);

test("an update over 16 KiB is skipped and the tool still finishes", async () => {
  const outputs = await run("large", "large");
  expect(progressOf(outputs)).toEqual(["small"]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.result", output: "done" });
});

test("an update that is not JSON fails the call with an error", async () => {
  const outputs = await run("circular", "circular");
  expect(progressOf(outputs)).toEqual([]);
  expect(resultOf(outputs)).toMatchObject({ type: "tool.error", message: expect.stringContaining("circular") });
});

test("a credential in an update never reaches the stream", async () => {
  const outputs = await run("leaks", "leaks");
  expect(progressOf(outputs)).toEqual([]);
  expect(resultOf(outputs)?.type).toBe("tool.error");
  expect(JSON.stringify(outputs)).not.toContain(SECRET);
});

test("the model reads the projected result and never the progress", async () => {
  const outputs = await run("shown", "shown");
  expect(resultOf(outputs)).toMatchObject({ output: { full: "client only" } });
  const prompt = JSON.stringify(mock.model.doStreamCalls.at(-1)?.prompt);
  expect(prompt).toContain("Model sees full");
  expect(prompt).not.toContain("stage");
});

test("parallel calls keep their updates apart", async () => {
  const outputs = await collect(sendMessage(client, {
    agent: "fetcher", session: "parallel",
    text: `parallel ${JSON.stringify([["steps", { steps: ["left"], result: "L" }], ["steps", { steps: ["right"], result: "R" }]])}`,
  }));
  const settled = new Map(outputs.flatMap((output) => (output.type === "tool.result" ? [[output.callId, output.output]] : [])));
  const updates = outputs.flatMap((output) => (output.type === "call.progress" ? [[settled.get(output.callId), output.output]] : []));
  expect(updates.sort()).toEqual([["L", "left"], ["R", "right"]]);
});

test("a reader that connects later gets the same updates", async () => {
  const live = await run("later", "steps", { steps: ["kept"], result: "done" });
  expect(progressOf(await collect(streamTurn(client, { agent: "fetcher", session: "later" }, 0)))).toEqual(progressOf(live));
});

test("eve's client shows the current step while the call runs, and clears it when the call settles", async () => {
  const { session } = await eve.sessions.create({ message: `call steps ${JSON.stringify({ steps: ["uploading", "going live"], pause: 3_000, result: "live" })}` });
  const store = new SessionStore({ session });
  const seen: unknown[] = [];
  let callId: string | undefined;
  const stop = store.subscribe(() => {
    const { view } = store.snapshot;
    callId ??= calls(view)[0]?.callId;
    const output = callId === undefined ? undefined : callPreview(view, callId)?.output;
    if (output !== undefined && output !== seen.at(-1)) seen.push(output);
  });
  void store.resume().catch(() => undefined);
  await expect.poll(() => seen, { timeout: 15_000 }).toEqual(["uploading", "going live"]);
  const reopened = new SessionStore({ session: eve.sessions.attach(session.id) });
  void reopened.resume().catch(() => undefined);
  await expect.poll(() => callPreview(reopened.snapshot.view, callId!)?.output, { timeout: 5_000 }).toBe("going live");
  await expect.poll(() => callId && callState(store.snapshot.view, callId), { timeout: 15_000 }).toBe("completed");
  stop();
  expect(seen).toEqual(["uploading", "going live"]);
  expect(callPreview(store.snapshot.view, callId!)).toBeUndefined();
}, 20_000);

test("an adapted tool projects what its generator returns", async () => {
  const adapted = adapt({
    description: "Projected", inputSchema: { type: "object" },
    async *execute() { yield "step"; return { rows: 2 }; },
    toModelOutput: (output: unknown) => toolOutput.text(JSON.stringify(output)),
  } as unknown as Parameters<typeof adapt>[0]);
  expect(await adapted.execute({}, { getSandbox: async () => undefined } as never)).toBe('{"rows":2}');
});

test("a rejected update closes the generator", async () => {
  let closed = false;
  const updates = async function* () {
    try { yield 1; await setTimeout(60_000); } finally { closed = true; }
  };
  await expect(toolOutputOf(updates(), () => { throw new Error("rejected"); })).rejects.toThrow("rejected");
  expect(closed).toBe(true);
});

test("toModelOutput is typed by what the tool settles with", () => {
  defineTool({
    description: "Returns", inputSchema: { type: "object" },
    async *execute() { yield "step"; return { rows: 2 }; },
    toModelOutput: (output) => { expectTypeOf(output).toEqualTypeOf<{ rows: number }>(); return toolOutput.text(""); },
  });
  defineTool({
    description: "Yields", inputSchema: { type: "object" },
    async *execute() { yield { step: 1 }; },
    toModelOutput: (output) => { expectTypeOf(output).toEqualTypeOf<{ step: number }>(); return toolOutput.text(""); },
  });
});

test("activity callbacks infer generator snapshots and the final return separately", () => {
  defineTool({
    description: "Report", inputSchema: z.object({ project: z.string() }),
    async *execute({ project }) { yield { phase: project }; return { rows: 3 }; },
    label: {
      start: ({ project }) => project.toUpperCase(),
      delta: (_input, partial) => partial.phase,
      complete: (_input, output) => String(output.rows),
    },
  });
});

test("a start-only label infers its input before execute", () => {
  defineTool({
    description: "Report", inputSchema: z.object({ project: z.string() }),
    label: { start: ({ project }) => project.toUpperCase() },
    execute: ({ project }) => project,
  });
});

test("activity text is bounded and invalid replacements retain the prior label", () => {
  const project = toolLabels({ label: {
    start: () => "X".repeat(520),
    delta: () => " \n\t",
    complete: () => Promise.reject(new Error("invalid async callback")) as never,
  } }, {}, () => true);
  expect(project("start")).toBe("X".repeat(500));
  expect(project("delta", {})).toBe("X".repeat(500));
  expect(project("complete", {})).toBe("X".repeat(500));
});
