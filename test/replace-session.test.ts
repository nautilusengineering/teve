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
