import { expect, test } from "vitest";
import type { MemoryToolsContext } from "../src/memory.js";
import { fileMemory, inMemory, MemoryDocumentConflictError } from "../src/memory/file.js";
import { defineMemory, defineMemoryProvider } from "../src/memory/index.js";
import { byPrincipal } from "../src/memory/scope.js";
import { createStreamChecker, isCompleted, isTerminal, type StoredLine } from "../src/vendor/eve/public/events/index.js";
import { EveError, SessionNotActiveError, type Delivery, type Session } from "../src/vendor/eve/public/sessions/index.js";

const signal = new AbortController().signal;
const at = "2026-10-09T00:00:00.000Z";

test("the built package resolves each new subpath by name", async () => {
  expect(Object.keys(await import("@nautilusengineering/teve/events"))).toEqual(expect.arrayContaining(["createStreamChecker", "isTerminal", "isCompleted", "foldEvents"]));
  expect(Object.keys(await import("@nautilusengineering/teve/hooks")).sort()).toEqual(["defineHook"]);
  expect(Object.keys(await import("@nautilusengineering/teve/extension")).sort()).toEqual(["defineExtension"]);
  expect(Object.keys(await import("@nautilusengineering/teve/extensions/code")).sort()).toEqual(["default"]);
  expect(Object.keys(await import("@nautilusengineering/teve/extensions/code/sandbox")).sort()).toEqual([
    "authenticateGitHub", "authenticateVercel", "installCodeTooling",
  ]);
  expect(Object.keys(await import("@nautilusengineering/teve/extensions/git")).sort()).toEqual(["default"]);
  expect(Object.keys(await import("@nautilusengineering/teve/extensions/git/tools")).sort()).toEqual(["gh"]);
  expect(Object.keys(await import("@nautilusengineering/teve/extensions/git/sandbox")).sort()).toEqual(
    expect.arrayContaining(["DEFAULT_EVE_GIT_SANDBOX_IMAGE", "VERCEL_EVE_GIT_SANDBOX_IMAGE", "executeGitHubShell"])
  );
  expect(Object.keys(await import("@nautilusengineering/teve/sessions")).sort()).toEqual(["EveError", "SessionNotActiveError"]);
  expect(Object.keys(await import("@nautilusengineering/teve/memory")).sort()).toEqual(["defineMemory", "defineMemoryProvider"]);
  expect(Object.keys(await import("@nautilusengineering/teve/memory/scope"))).toEqual(["byPrincipal"]);
  expect(Object.keys(await import("@nautilusengineering/teve/memory/file")).sort()).toEqual(["MemoryDocumentConflictError", "fileMemory", "inMemory"]);
  expect(Object.keys(await import("@nautilusengineering/teve/schedules/testing")).sort()).toEqual(["inMemoryScheduleProvider"]);
  expect(Object.keys(await import("@nautilusengineering/teve/experimental/schedules/testing")).sort()).toEqual(["inMemoryScheduleProvider"]);
});

test("teve/events: isTerminal and isCompleted read a fact's type and outcome", () => {
  const settled = (outcome: string) => ({ type: "turn.settled", data: { outcome, turnId: "turn_0" } });
  expect(isTerminal(settled("completed"))).toBe(true);
  expect(isTerminal({ type: "turn.started" })).toBe(false);
  expect(isCompleted(settled("completed"))).toBe(true);
  expect(isCompleted(settled("failed"))).toBe(false);
  expect(isCompleted({ type: "turn.started" })).toBe(false);
});

test("teve/events: createStreamChecker accepts a valid stream and reports a turn that settles twice", () => {
  const scope = { turnId: "turn_0" };
  const stream: StoredLine[] = [
    { at, facts: [{ data: {}, type: "session.started" }] },
    { at, facts: [{ data: { follows: null, turnId: "turn_0" }, scope, type: "turn.started" }] },
    { at, facts: [{ data: { outcome: "completed", turnId: "turn_0" }, scope, type: "turn.settled" }] },
  ];
  const valid = createStreamChecker();
  expect(stream.flatMap((line, position) => valid.check(line, position))).toEqual([]);

  const twice = createStreamChecker();
  expect([...stream, stream[2]!].flatMap((line, position) => twice.check(line, position).map((v) => v.rule))).toEqual([
    "one-terminal",
  ]);
});

test("teve/sessions: EveError and SessionNotActiveError narrow with is()", () => {
  const error = new EveError("boom", "It broke.");
  expect(error).toMatchObject({ name: "EveError", code: "boom", message: "It broke." });
  expect(EveError.is(error)).toBe(true);
  expect(EveError.is(new Error("plain"))).toBe(false);
  const inactive = new SessionNotActiveError({ retryable: true });
  expect(inactive).toMatchObject({ name: "SessionNotActiveError", code: "session_not_ready", retryable: true });
  expect(SessionNotActiveError.is(inactive)).toBe(true);
  expect(EveError.is(inactive)).toBe(true);
  expect(SessionNotActiveError.is(Object.assign(new Error("gone"), { name: "SessionNotActiveError" }))).toBe(true);
  expect(SessionNotActiveError.is(error)).toBe(false);

  // Session and Delivery are types only. This fails the typecheck when either stops resolving.
  const read = (session: Session, delivery: Delivery) => [session.id, delivery.deliveryId];
  expect(read).toBeTypeOf("function");
});

const auth = (principalType: string, principalId = "alice", issuer?: string) => ({
  agent: "keeper",
  channel: null,
  session: { id: "s1", auth: { current: { attributes: {}, authenticator: "test", principalId, principalType, issuer } } },
});

test("teve/memory/scope: byPrincipal separates signed-in callers and turns memory off for the rest", () => {
  expect(byPrincipal(auth("user"))).toBe('["user","test",null,"alice"]');
  expect(byPrincipal(auth("user", "alice", "https://idp.example"))).toBe('["user","test","https://idp.example","alice"]');
  expect(byPrincipal(auth("user", "bob"))).not.toBe(byPrincipal(auth("user")));
  expect(byPrincipal(auth("local-dev"))).toBe("local-dev");
  expect(byPrincipal(auth("anonymous"))).toBeNull();
  expect(byPrincipal(auth("runtime"))).toBeNull();
  expect(byPrincipal({ agent: "keeper", channel: null, session: { id: "s1", auth: { current: null } } })).toBeNull();
});

test("teve/memory/file: inMemory writes only against the version it last returned", async () => {
  const backend = inMemory();
  expect(await backend.read({ key: "k", signal })).toBeNull();
  const first = await backend.write({ key: "k", content: "one", expectedVersion: null, signal });
  expect(await backend.read({ key: "k", signal })).toEqual(first);
  await expect(backend.write({ key: "k", content: "two", expectedVersion: null, signal })).rejects.toSatisfy(
    MemoryDocumentConflictError.is
  );
  const second = await backend.write({ key: "k", content: "two", expectedVersion: first.version, signal });
  expect(second.version).not.toBe(first.version);
  expect(await inMemory().read({ key: "k", signal })).toBeNull();
});

const scoped = (key: string): MemoryToolsContext => ({
  memory: { scope: { key, namespace: "memory:facts", value: key }, slot: "facts" },
  session: { id: "s1", auth: { current: null } },
  channel: null,
  abortSignal: signal,
});
const recall = (provider: ReturnType<typeof fileMemory>, key: string) =>
  provider.recall["turn.started"]({ ...scoped(key), messages: [], operationId: "op", turn: { id: "t1", sequence: 0, input: [] } });

test("teve/memory/file: fileMemory gives teve tools that edit one document for each scope key", async () => {
  const provider = defineMemory({ scope: byPrincipal, provider: defineMemoryProvider(fileMemory({ backend: inMemory() })) }).provider;
  expect(provider.capture).toBeUndefined();
  expect(await recall(provider, "a")).toBeNull();

  const tools = (await provider.tools?.(scoped("a")))!;
  expect(Object.keys(tools).sort()).toEqual(["remove_memory", "save_memory"]);
  // teve reads a plain JSON Schema here, not eve's { jsonSchema } wrapper.
  expect(tools.save_memory!.inputSchema).toMatchObject({ type: "object", required: ["text"] });

  const context = { abortSignal: signal, sessionId: "s1" } as never;
  await tools.save_memory!.execute({ text: "  Likes   tea. " }, context);
  await tools.save_memory!.execute({ text: "Likes tea." }, context);
  await tools.save_memory!.execute({ text: "Uses vim." }, context);
  await expect(tools.save_memory!.execute({ text: 5 }, context)).rejects.toThrow();
  const recalled = await recall(provider, "a");
  expect(recalled?.messages).toHaveLength(1);
  expect(recalled?.messages[0]).toMatchObject({ id: "file-memory-document" });
  expect(recalled?.messages[0]?.content).toContain("0: Likes tea.\n1: Uses vim.");
  expect(recalled?.messages[0]?.content).toContain("`facts__remove_memory`");
  expect(await recall(provider, "b")).toBeNull();

  await tools.remove_memory!.execute({ index: 0 }, context);
  expect((await recall(provider, "a"))?.messages[0]?.content).toContain("1: Uses vim.");
  expect((await recall(provider, "a"))?.messages[0]?.content).not.toContain("Likes tea.");
});

test("teve/memory/file: fileMemory limits the recalled text and needs a backend outside teve dev", async () => {
  const small = (await fileMemory({ backend: inMemory(), maxCharacters: 60 }).tools?.(scoped("a")))!;
  await expect(small.save_memory!.execute({ text: "x".repeat(80) }, { abortSignal: signal } as never)).rejects.toThrow(
    /60-character limit/
  );
  expect(() => fileMemory({ backend: inMemory(), maxCharacters: 0 })).toThrow(/positive safe integer/);

  const before = process.env.TEVE_DEV;
  try {
    delete process.env.TEVE_DEV;
    expect(() => fileMemory()).toThrow(/requires an explicit backend outside teve dev/);
    process.env.TEVE_DEV = "1";
    expect(await recall(fileMemory(), "a")).toBeNull();
  } finally {
    if (before === undefined) delete process.env.TEVE_DEV;
    else process.env.TEVE_DEV = before;
  }
});
