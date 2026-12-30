import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Interaction } from "../../src/vendor/eve/protocol/session-projection/tables.ts";
import { ClientToolCard, ClientToolCardContent } from "./ClientToolCard.tsx";
import type { PendingInteraction } from "../../src/http-client.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { useTeveAgent, type UseTeveAgentOptions } from "../../src/react.ts";
import type { TeveHttpClient } from "../../src/http-client.ts";

type Cleanup = () => void;
type CardHooks = {
  state(initial: unknown): [unknown, (value: unknown) => void];
  ref(initial: unknown): { current: unknown };
  effect(setup: () => Cleanup | void, deps?: readonly unknown[]): void;
};
const mocks = vi.hoisted(() => ({ hooks: undefined as CardHooks | undefined, eveAgent: vi.fn() }));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => mocks.hooks?.state(initial) ?? react.useState(initial),
    useRef: (initial: unknown) => mocks.hooks?.ref(initial) ?? react.useRef(initial),
    useEffect: (setup: () => Cleanup | void, deps?: readonly unknown[]) =>
      mocks.hooks ? mocks.hooks.effect(setup, deps) : react.useEffect(setup, deps),
  };
});
vi.mock("../../src/vendor/eve/client/frameworks/react/use-eve-agent.js", () => ({ useEveAgent: mocks.eveAgent }));

const pending: Interaction = {
  interactionId: "approval_1",
  turnId: "turn_0",
  stepIndex: 0,
  status: "open",
  request: {
    kind: "approval",
    prompt: "Publish the draft?",
    options: [
      { id: "approve", label: "Approve", style: "primary" },
      { id: "deny", label: "Deny", style: "danger" },
    ],
  },
};
const respond = vi.fn(async () => undefined);

test("a pending approval shows its proposed input and both decisions", () => {
  const html = renderToStaticMarkup(<ApprovalCard input={{ target: "draft" }} interaction={pending} respond={respond} sourceName="reviewer" />);
  expect(html).toContain("Publish the draft?");
  expect(html).toContain("reviewer");
  expect(html).toContain("&quot;target&quot;: &quot;draft&quot;");
  expect(html).toContain("Denial note (optional)");
  expect(html).toContain(">Approve</button>");
  expect(html).toContain(">Deny</button>");
});

test("a settled approval shows the outcome and note with no response controls", () => {
  const settled: Interaction = {
    ...pending, status: "settled", outcome: "declined",
    answer: { interactionId: pending.interactionId, optionId: "deny", text: "Use the staging draft." },
  };
  const html = renderToStaticMarkup(<ApprovalCard interaction={settled} respond={respond} />);
  expect(html).toContain("Denied");
  expect(html).toContain("Use the staging draft.");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<input");
});

const clientInteraction = {
  ...pending,
  interactionId: "client_tool_1",
  request: { kind: "client-tool", prompt: "Complete local color." },
} as unknown as Interaction;

const clientPending: PendingInteraction = {
  interactionId: clientInteraction.interactionId, subject: { callId: "call_1" }, turnId: clientInteraction.turnId,
  toolName: "local_color", input: { name: "color" }, outputSchema: { type: "string" }, expiresAt: 1,
  request: { kind: "client-tool", prompt: "Complete local color." },
};
const fields = { interaction: clientInteraction, pending: clientPending, entry: '"blue"', onChange: () => {}, onSubmit: () => {} };

test("an open client tool displays the schema and accepts a result or an error", () => {
  const html = renderToStaticMarkup(<ClientToolCardContent {...fields} />);
  expect(html).toContain("Arguments and result schema");
  expect(html).toContain("&quot;type&quot;: &quot;string&quot;");
  expect(html).toContain("JSON result or error message");
  expect(html).toContain(">Submit result</button>");
  expect(html).toContain(">Report error</button>");
});

test("a submitted client result disables edits while its settlement is pending", () => {
  const html = renderToStaticMarkup(<ClientToolCardContent {...fields} submission="sent" />);
  expect(html).toContain("Result submitted.");
  expect(html.match(/disabled=""/g)).toHaveLength(3);
});

test("a client tool refusal leaves controls open for a correction", () => {
  const html = renderToStaticMarkup(<ClientToolCardContent {...fields} error="Client tool output must be a string" />);
  expect(html).toContain('role="alert"');
  expect(html).toContain("Client tool output must be a string");
  expect(html).not.toContain('disabled=""');
});

test("a cancelled client tool closes its input controls", () => {
  const interaction: Interaction = { ...clientInteraction, status: "settled", outcome: "interrupted" };
  const html = renderToStaticMarkup(<ClientToolCardContent {...fields} interaction={interaction} />);
  expect(html).toContain("Cancelled");
  expect(html).not.toContain("<textarea");
  expect(html).not.toContain("<button");
});


type CardProps = Parameters<typeof ClientToolCard>[0];

function mountCard(agent: CardProps["agent"]) {
  const states: unknown[] = [];
  const refs: { current: unknown }[] = [];
  let stateIndex = 0;
  let refIndex = 0;
  let dependencies: readonly unknown[] | undefined;
  let cleanup: Cleanup | void;
  const hooks: CardHooks = {
    state(initial) {
      const i = stateIndex++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (value) => { states[i] = value; }];
    },
    ref(initial) {
      return refs[refIndex++] ??= { current: initial };
    },
    effect(setup, deps) {
      if (dependencies && deps?.every((value, i) => Object.is(value, dependencies?.[i]))) return;
      cleanup?.();
      dependencies = deps;
      cleanup = setup();
    },
  };
  return {
    render(interaction = clientInteraction): Parameters<typeof ClientToolCardContent>[0] {
      stateIndex = 0;
      refIndex = 0;
      mocks.hooks = hooks;
      try {
        return ClientToolCard({ agent, interaction }).props;
      } finally {
        mocks.hooks = undefined;
      }
    },
    unmount: () => cleanup?.(),
  };
}

test("the card keeps its claim through a refused result and reload, then aborts on settlement", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  let claimed = false;
  const expiresAt = Date.now() + 60_000;
  const pendingInteractions = vi.fn(async () => [{ ...clientPending, expiresAt, claimed }]);
  const claimTool = vi.fn<CardProps["agent"]["claimTool"]>(async () => {
    claimed = true;
    return { interactionId: clientPending.interactionId };
  });
  const submitToolResult = vi.fn<CardProps["agent"]["submitToolResult"]>()
    .mockRejectedValueOnce(new Error("Use a different value."))
    .mockImplementation(() => new Promise(() => {}));
  const agent = { pendingInteractions, claimTool, submitToolResult };
  const first = mountCard(agent);
  const reloaded = mountCard(agent);
  try {
    first.render();
    await vi.waitFor(() => expect(first.render().pending).toBeDefined());
    first.render().onChange('"blue"');
    first.render().onSubmit("output");
    await vi.waitFor(() => expect(first.render().error).toBe("Use a different value."));
    const secret = claimTool.mock.calls[0]?.[1];
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect([...stored.values()]).toEqual([secret]);
    expect(claimTool.mock.invocationCallOrder[0]).toBeLessThan(submitToolResult.mock.invocationCallOrder[0]!);
    first.unmount();

    reloaded.render();
    await vi.waitFor(() => expect(reloaded.render().pending?.claimed).toBe(true));
    expect(reloaded.render().blocked).toBeUndefined();
    reloaded.render().onChange('"red"');
    reloaded.render().onSubmit("output");
    await vi.waitFor(() => expect(submitToolResult).toHaveBeenCalledTimes(2));
    expect(submitToolResult.mock.calls[1]?.slice(0, 3)).toEqual([clientPending.interactionId, secret, { output: "red" }]);
    const signal = submitToolResult.mock.calls[1]?.[3];
    reloaded.render({ ...clientInteraction, status: "settled", outcome: "interrupted" });
    expect(signal?.aborted).toBe(true);
    expect(stored.size).toBe(0);
  } finally {
    first.unmount();
    reloaded.unmount();
    vi.unstubAllGlobals();
  }
});

test.each(["claimed", "expired"] as const)("a reload shows a %s client call without editing controls", async (status) => {
  const agent: CardProps["agent"] = {
    pendingInteractions: async () => [{ ...clientPending, claimed: true, expiresAt: Date.now() + (status === "expired" ? -1 : 60_000) }],
    claimTool: vi.fn(),
    submitToolResult: vi.fn(),
  };
  const mounted = mountCard(agent);
  try {
    mounted.render();
    await vi.waitFor(() => expect(mounted.render().blocked).toBe(status));
    const markup = renderToStaticMarkup(<ClientToolCardContent {...mounted.render()} />);
    expect(markup).toContain(status === "claimed" ? "Another client claimed this tool." : "Expired");
    expect(markup).not.toContain("<textarea");
    expect(agent.claimTool).not.toHaveBeenCalled();
  } finally {
    mounted.unmount();
  }
});

test("React validates declarations before prewarming and retires a refused first session", async () => {
  const sendMessage = vi.fn().mockRejectedValue(Object.assign(new Error("Declarations are disabled"), { status: 403 }));
  const http = { sendMessage } as unknown as TeveHttpClient;
  const end = vi.fn(async () => undefined);
  const prewarm = vi.fn();
  const newSession = vi.fn();
  mocks.eveAgent.mockImplementation((options: UseTeveAgentOptions) => {
    prewarm.mockImplementation(async () => options.onSessionChange?.({ sessionId: "idle", streamIndex: 0 }));
    newSession.mockImplementation(() => options.onSessionChange?.(undefined));
    return { prewarm, end, newSession };
  });
  let agent!: ReturnType<typeof useTeveAgent>;
  function Probe() {
    agent = useTeveAgent({ httpClient: http });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const tool = { name: "local", description: "Client tool.", inputSchema: {}, outputSchema: {} };
  await expect(agent.sendWithClientTools("hello", [{ ...tool, outputSchema: { anyOf: [] } }])).rejects.toThrow("unsupported schema keyword");
  expect(prewarm).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  await expect(agent.sendWithClientTools("hello", [tool])).rejects.toThrow("Declarations are disabled");
  expect(prewarm).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
  expect(newSession).toHaveBeenCalledTimes(1);
});
