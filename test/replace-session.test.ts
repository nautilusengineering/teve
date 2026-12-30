import { afterEach, expect, test, vi } from "vitest";
import { SessionStore, type ReplaceSessionOptions, type SessionSnapshot } from "../src/http-client.js";
import { Client } from "../src/vendor/eve/client/index.js";
import { eventsOfLine } from "../src/vendor/eve/protocol/session-lines.js";
import { EVE_MESSAGE_STREAM_VERSION, EVE_STREAM_TAIL_INDEX_HEADER, EVE_STREAM_VERSION_HEADER } from "../src/vendor/eve/protocol/session-http.js";

const baseUrl = "https://teve.test";
const initialSession = { sessionId: "original", streamIndex: 0 };
const at = "2026-12-23T00:00:00.000Z";
const deliveryId = "d_loaded";
const turnId = "turn_0";
const snapshot: SessionSnapshot = {
  session: { sessionId: "loaded", streamIndex: 1, inbox: "saved-inbox" },
  events: eventsOfLine({
    at,
    facts: [
      { type: "delivery.admitted", data: { deliveryId, source: { channel: "eve" } } },
      { type: "turn.started", scope: { turnId }, data: { turnId, cause: { deliveryId }, follows: null } },
      { type: "delivery.consumed", scope: { turnId }, data: { turnId, deliveryId, parts: [{ kind: "text", text: "Saved message" }] } },
      { type: "turn.settled", scope: { turnId }, data: { turnId, outcome: "completed" } },
      { type: "delivery.settled", data: { deliveryId, turnId, outcome: "handled" } },
    ],
  }, 0, at),
};

function stream(value: string) {
  const line = { at, facts: [{ type: "data.emitted", data: { kind: "note", value } }] };
  return new Response(JSON.stringify(line) + '\n{"$eve":"stream.ended"}\n', {
    headers: { [EVE_STREAM_VERSION_HEADER]: EVE_MESSAGE_STREAM_VERSION, [EVE_STREAM_TAIL_INDEX_HEADER]: "1" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("replaceSession publishes hydrated history once and ignores the old stream and late receipt", async () => {
  const post = Promise.withResolvers<Response>();
  const read = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method === "POST" ? post.promise : read.promise);
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession });
  const release = store.observe();
  const onSessionChange = vi.fn();
  const onEvent = vi.fn();
  const onError = vi.fn();
  store.setCallbacks({ onSessionChange, onEvent, onError });
  const pending = store.send({ message: "Old optimistic message" }).catch((error: unknown) => error);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const publish = vi.fn(() => store.snapshot);
  store.subscribe(publish);
  await store.replaceSession(snapshot);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveReturnedWith(store.snapshot);
  expect(store.snapshot).toMatchObject({ ...snapshot, status: "idle" });
  expect(store.snapshot.messages.filter(message => message.role === "user")).toMatchObject([
    { parts: [{ type: "text", text: "Saved message" }] },
  ]);
  expect(fetch.mock.calls.map(([, init]) => init.signal?.aborted)).toEqual([true, true]);
  read.resolve(stream("stale"));
  post.resolve(Response.json({ sessionId: "original", deliveryId: "late" }));
  expect(await pending).toMatchObject({ name: "AbortError" });
  expect(onEvent).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  expect(onSessionChange).toHaveBeenCalledExactlyOnceWith(snapshot.session);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  release();
});

test("replaceSession resumes at the hydrated cursor and delivers only the new events to callbacks", async () => {
  const fetch = vi.fn(async (_url: string) => stream("tail"));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession, followWhile: () => false });
  const onEvent = vi.fn();
  store.setCallbacks({ onEvent });
  const statuses: string[] = [];
  store.subscribe(() => statuses.push(store.snapshot.status));
  const options: ReplaceSessionOptions = { resume: true };
  const pending = store.replaceSession(snapshot, options);
  expect(store.snapshot).toMatchObject({ ...snapshot, status: "resuming" });
  await pending;
  const url = new URL(fetch.mock.calls[0]![0]);
  expect(url.pathname).toMatch(/\/loaded\/stream$/);
  expect(url.searchParams.get("startIndex")).toBe("1");
  expect(statuses).toEqual(["resuming", "idle"]);
  expect(store.snapshot.session?.streamIndex).toBe(2);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { kind: "note", value: "tail" } }));
});

test("replaceSession rejects malformed history and external handles without changing the active snapshot", async () => {
  const store = new SessionStore({ baseUrl, initialSession });
  const before = store.snapshot;
  const events = snapshot.events.map(event => ({ ...event, meta: { ...event.meta, next: -1 } }));
  await expect(store.replaceSession({ ...snapshot, events })).rejects.toThrow("meta.next");
  expect(store.snapshot).toBe(before);
  const bound = new SessionStore({ session: new Client({ baseUrl }).sessions.attach("external") });
  const previous = bound.snapshot;
  await expect(bound.replaceSession(snapshot)).rejects.toThrow("requires a store backed by an eve Client");
  expect(bound.snapshot).toBe(previous);
});

test("a failed replacement keeps the active session and its stream usable", async () => {
  const cancelled = vi.fn();
  const data = new TextEncoder().encode(JSON.stringify({
    at, facts: [{ type: "data.emitted", data: { kind: "note", value: "live original" } }],
  }) + "\n");
  const read = new Response(new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(data),
    cancel: cancelled,
  }), { headers: { [EVE_STREAM_VERSION_HEADER]: EVE_MESSAGE_STREAM_VERSION, [EVE_STREAM_TAIL_INDEX_HEADER]: "0" } });
  const fetch = vi.fn(async (url: string, init: RequestInit) => init.method === "POST"
    ? Response.json({ sessionId: "original", deliveryId: "still-active" })
    : read);
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession });
  const release = store.observe();
  await store.resume();
  const before = store.snapshot;
  const bad = { ...snapshot, session: { ...snapshot.session, sessionId: "" } };
  await expect(store.replaceSession(bad)).rejects.toThrow("sessionId must be a non-empty string");
  expect(store.snapshot).toBe(before);
  expect(cancelled).not.toHaveBeenCalled();
  expect(await store.send({ message: "Still here" })).toMatchObject({
    sessionId: "original", deliveryId: "still-active",
  });
  expect(fetch.mock.calls.every(([url]) => new URL(url).pathname.includes("/original"))).toBe(true);
  await store.replaceSession(snapshot);
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  release();
});

test("successive replacements abort reconnect and catch-up while preserving the same observer", async () => {
  const oldReconnect = Promise.withResolvers<Response>();
  const middleRead = Promise.withResolvers<Response>();
  let oldReads = 0;
  const fetch = vi.fn((url: string, _init: RequestInit) => {
    if (url.includes("/original/")) {
      if (++oldReads === 1) return Promise.resolve(new Response(null, { status: 503 }));
      return oldReconnect.promise;
    }
    if (url.includes("/middle/")) return middleRead.promise;
    return Promise.resolve(stream("winner"));
  });
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession, followWhile: () => false });
  const release = store.observe();
  const observed: string[] = [];
  store.subscribe(() => observed.push(store.snapshot.session!.sessionId));
  const onEvent = vi.fn();
  const onError = vi.fn();
  store.setCallbacks({ onEvent, onError });
  const original = store.resume().catch((error: unknown) => error);
  await vi.waitFor(() => expect(oldReads).toBe(2));
  const middle = store.replaceSession({ session: { sessionId: "middle", streamIndex: 0 }, events: [] }, { resume: true })
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes("/middle/"))).toBe(true));
  const winner = store.replaceSession(snapshot, { resume: true });
  oldReconnect.resolve(stream("stale original"));
  middleRead.resolve(stream("stale middle"));
  expect(await original).toMatchObject({ name: "AbortError" });
  expect(await middle).toMatchObject({ name: "AbortError" });
  await winner;
  expect(observed).toEqual(["original", "middle", "loaded", "loaded"]);
  expect(fetch.mock.calls.filter(([url]) => !url.includes("/loaded/")).every(([, init]) => init.signal?.aborted)).toBe(true);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { kind: "note", value: "winner" } }));
  expect(onError).not.toHaveBeenCalled();
  release();
});

test("a replaced stream publishes server position markers and uses that cursor when reopened", async () => {
  const fetch = vi.fn(async (_url: string) => new Response(
    '{"$eve":"position","next":5}\n{"$eve":"stream.ended"}\n',
    { headers: { [EVE_STREAM_VERSION_HEADER]: EVE_MESSAGE_STREAM_VERSION, [EVE_STREAM_TAIL_INDEX_HEADER]: "4" } },
  ));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession, followWhile: () => false });
  await store.replaceSession(snapshot, { resume: true });
  expect(store.snapshot.session?.streamIndex).toBe(5);
  expect(store.snapshot.events).toEqual(snapshot.events);
  await store.resume();
  expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("startIndex"))).toEqual(["1", "5"]);
});

test("a replacement made by the creation callback does not open a stream for the old send", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === "POST"
    ? Response.json({ sessionId: "original", deliveryId: "late" })
    : stream("unexpected"));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl });
  store.setCallbacks({
    onSessionChange: (session) => {
      if (session?.sessionId === "original") void store.replaceSession(snapshot);
    },
  });
  await expect(store.send({ message: "Old" })).rejects.toMatchObject({ name: "AbortError" });
  expect(store.snapshot.session?.sessionId).toBe("loaded");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("releasing observation after a swap removes an unconfirmed send", async () => {
  const post = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method === "POST"
    ? post.promise
    : Promise.resolve(stream("live")));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession });
  const release = store.observe();
  await store.replaceSession(snapshot);
  const send = store.send({ message: "Abandoned" }).catch((error: unknown) => error);
  await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init.method === "POST")).toBe(true));
  expect(store.snapshot.messages).toHaveLength(2);
  release();
  post.resolve(Response.json({ sessionId: "loaded", deliveryId: "late" }));
  expect(await send).toMatchObject({ name: "AbortError" });
  expect(store.snapshot.messages).toHaveLength(1);
  expect(store.snapshot.status).toBe("idle");
});

test("releasing observation after a swap removes an unaccepted answer", async () => {
  const post = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method === "POST"
    ? post.promise
    : Promise.resolve(stream("live")));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, initialSession });
  const release = store.observe();
  const events = eventsOfLine({
    at,
    facts: [
      { type: "turn.started", scope: { turnId }, data: { turnId, cause: { deliveryId }, follows: null } },
      { type: "interaction.opened", scope: { turnId }, data: {
        interactionId: "question", subject: { turnId }, request: { kind: "question", prompt: "Pick an option" },
      } },
    ],
  }, 0, at);
  await store.replaceSession({ ...snapshot, events });
  const interaction = () => store.snapshot.messages.flatMap((message) => message.parts).find((part) => part.type === "interaction");
  const answer = { interactionId: "question", text: "My answer" };
  const send = store.send({ answers: [answer] }).catch((error: unknown) => error);
  await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init.method === "POST")).toBe(true));
  expect(interaction()).toMatchObject({ answer });
  release();
  post.resolve(Response.json({ sessionId: "loaded", deliveryId: "late" }));
  expect(await send).toMatchObject({ name: "AbortError" });
  expect(interaction()).toMatchObject({ status: "open" });
  expect(interaction()).not.toHaveProperty("answer");
});

test("operationId survives a failed replacement and a lost idle prewarm response", async () => {
  let posts = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "POST") return stream("tail");
    if (++posts === 1) throw new TypeError("Lost idle create response");
    return new URL(url).pathname.endsWith("/session")
      ? Response.json({ sessionId: "original" })
      : Response.json({ sessionId: "original", deliveryId: "first" });
  });
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, operationId: "op-idle" });
  await expect(store.prewarm()).rejects.toThrow("Lost idle create response");
  await expect(store.replaceSession({ ...snapshot, session: { ...snapshot.session, sessionId: "" } })).rejects.toThrow();
  await store.send({ message: "First" });
  expect(fetch.mock.calls.filter(([, init]) => init.method === "POST").map(([url, init]) =>
    [new URL(url).pathname, JSON.parse(String(init.body))])).toEqual([
    ["/eve/v1/session", { operationId: "op-idle" }],
    ["/eve/v1/session", { operationId: "op-idle" }],
    ["/eve/v1/session/original", { message: "First" }],
  ]);
});

test("the initial creation operationId is never sent on an attached or reset session", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === "POST"
    ? Response.json({ sessionId: "loaded", deliveryId: "receipt" })
    : stream("tail"));
  vi.stubGlobal("fetch", fetch);
  const store = new SessionStore({ baseUrl, operationId: "first-create" });
  await store.send({ message: "First" });
  await store.send({ message: "Attached send" });
  await store.replaceSession(snapshot);
  await store.send({ message: "After replacement" });
  const reset = new SessionStore({ baseUrl, operationId: "discard-on-reset" });
  reset.newSession();
  await reset.send({ message: "After reset" });
  expect(fetch.mock.calls.filter(([, init]) => init.method === "POST").map(([, init]) => JSON.parse(String(init.body)))).toEqual([
    { message: "First", operationId: "first-create" },
    { message: "Attached send" },
    { message: "After replacement", inbox: "saved-inbox" },
    { message: "After reset" },
  ]);
});
