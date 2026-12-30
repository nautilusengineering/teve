import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { useTeveAgent, type SessionSnapshot, type UseTeveAgentOptions } from "../../src/react.ts";
import { Client } from "../../src/vendor/eve/client/index.ts";

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
vi.mock("react", async load => ({
  ...await load<typeof import("react")>(),
  useEffect: (effect: () => void | (() => void)) => effects.push(effect),
}));

const baseUrl = "https://teve.test";
const snapshot: SessionSnapshot = { session: { sessionId: "loaded", streamIndex: 0 }, events: [] };
const cleanup: Array<() => void> = [];

function mount(options: UseTeveAgentOptions) {
  let agent!: ReturnType<typeof useTeveAgent>;
  function Probe() {
    agent = useTeveAgent({ baseUrl, ...options });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  for (const setup of effects.splice(0)) {
    const dispose = setup();
    if (dispose) cleanup.push(dispose);
  }
  return agent;
}

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("useTeveAgent replaces before mount resume and routes client tools to the loaded session", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string) => Response.json({ ok: true, interactions: [] }));
  vi.stubGlobal("fetch", fetch);
  const onSessionChange = vi.fn();
  const agent = mount({ initialSession: { sessionId: "original", streamIndex: 0 }, resume: true, onSessionChange });
  expect(agent.status).toBe("resuming");
  await agent.replaceSession(snapshot);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).not.toHaveBeenCalled();
  expect(onSessionChange).toHaveBeenCalledExactlyOnceWith(snapshot.session);
  await agent.pendingInteractions();
  expect(fetch.mock.calls[0]?.[0]).toContain("/loaded/interactions");
});

test("a rejected replacement leaves mount resume scheduled for an external session", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string) => new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const session = new Client({ baseUrl }).sessions.attach("external");
  const agent = mount({ session, resume: true });
  await expect(agent.replaceSession(snapshot)).rejects.toThrow("requires a store backed by an eve Client");
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch.mock.calls[0]?.[0]).toContain("/external/stream");
});

test("a queued send cannot cross sessions when client tool prewarm completes late", async () => {
  const opening = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => opening.promise);
  vi.stubGlobal("fetch", fetch);
  const agent = mount({});
  const tool = { name: "local", description: "Client tool.", inputSchema: {}, outputSchema: {} };
  const first = agent.sendWithClientTools("start", [tool]);
  const queued = agent.send("queued");
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await agent.replaceSession(snapshot);
  opening.resolve(Response.json({ sessionId: "original" }));
  const results = await Promise.allSettled([first, queued]);
  expect(results).toMatchObject([
    { status: "rejected", reason: { name: "AbortError" } },
    { status: "rejected", reason: { name: "AbortError" } },
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
});
