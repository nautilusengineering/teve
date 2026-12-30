import { createMemoryState } from "@chat-adapter/state-memory";
import { expect, test } from "vitest";
import {
  deliverSegment,
  projectDynamicChannel,
  type SegmentCheckpoint,
  sessionEvents,
  type StreamItem,
} from "../src/channels/deliver.js";
import { sessionLineTranslator } from "../src/channels/session-lines.js";
import { channelDefinition } from "../src/channels/shims/channel.js";
import { EVENTS_TOPIC, MODEL_RESTART, MODEL_TOPIC } from "../src/types.js";
import { createStreamChecker } from "../src/vendor/eve/protocol/session-events/checker.js";
import type { StoredLine } from "../src/vendor/eve/protocol/session-events/envelope.js";
import { chatSdkChannel } from "../src/vendor/eve/public/channels/chat-sdk/index.js";
import { createTestAdapter, platformCalls } from "./fixtures/project/lib/chat-adapter.js";

const { adapter, textOf } = createTestAdapter("unit");
const { channel } = chatSdkChannel({ userName: "teve", adapters: { unit: adapter }, state: createMemoryState() });
const definition = channelDefinition(channel);
if (definition === undefined) throw new Error("chatSdkChannel() did not return a channel.");

const threadState = (id: string) => ({
  pendingAuthMessageIds: {},
  thread: { _type: "chat:Thread", adapterName: "unit", channelId: id, id, isDM: false },
});

function stream() {
  let offset = 0;
  const event = (data: unknown): StreamItem => ({ topic: EVENTS_TOPIC, data, offset: offset++ });
  const model = (part: unknown): StreamItem => ({
    topic: MODEL_TOPIC,
    data: new TextEncoder().encode(JSON.stringify(part)),
    offset: offset++,
  });
  const text = (id: string, ...deltas: string[]) => deltas.map((delta) => model({ type: "text-delta", id, delta }));
  const finish = (reason: "stop" | "tool-calls") => model({ type: "finish", finishReason: { unified: reason } });
  return { event, model, text, finish };
}

type Stream = ReturnType<typeof stream>;

async function* of(items: StreamItem[]) {
  yield* items;
}

const callsIn = (thread: string) =>
  platformCalls
    .filter((call) => call.threadId === thread)
    .map((call) => [call.method, textOf(call.body) ?? call.body] as const);

test("a turn shows a status, streams the reply into one message, and ends with the whole reply", async () => {
  const { event, text, finish } = stream();
  const result = await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-1", begins: ["m-1"], channel: { name: "chat", offset: 0, state: threadState("u-1") } },
    of([
      event({ type: "turn.end", text: "an earlier answer" }),
      event({ type: "message.user", text: "hi", id: "m-1" }),
      ...text("0", "Let me check."),
      finish("tool-calls"),
      event({ type: "tool.call", callId: "c-1", tool: "get_weather", input: { city: "Paris" } }),
      event({ type: "tool.result", callId: "c-1", tool: "get_weather", output: { temperatureC: 21 } }),
      ...text("0", "It is ", "21 degrees."),
      finish("stop"),
      event({ type: "turn.end", text: "It is 21 degrees." }),
    ])
  );

  expect(callsIn("u-1")).toEqual([
    ["startTyping", "Working..."],
    ["postMessage", "Let me check."],
    ["startTyping", "Let me check."],
    ["postMessage", "It is "],
    ["editMessage", "It is 21 degrees."],
  ]);
  expect(result).toMatchObject({ offset: 10, tables: undefined });
});

test("a question is a card, the answer replaces its buttons, and the tables carry the question between the two", async () => {
  const { event, finish, text } = stream();
  const question = {
    allowFreeform: true,
    display: "select",
    prompt: "Which color?",
    options: [
      { id: "Red", label: "Red", description: "Warm." },
      { id: "Blue", label: "Blue", description: "Cool." },
    ],
  };
  const asked = await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-2", begins: ["m-2"], channel: { name: "chat", offset: 0, state: threadState("u-2") } },
    of([
      event({ type: "message.user", text: "hi", id: "m-2" }),
      event({ type: "tool.call", callId: "c-2", tool: "ask_question", input: { question: "Which color?" } }),
      event({ type: "question.asked", callId: "c-2", tool: "ask_question", question }),
    ])
  );
  const card = JSON.stringify(callsIn("u-2").at(-1));
  expect(card).toContain("eve_input:c-2:Red");
  expect(card).toContain("eve_input:c-2:Blue");
  expect(asked.tables).toBeDefined();

  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-2", channel: { name: "chat", ...JSON.parse(JSON.stringify(asked)) } },
    of([
      event({ type: "tool.result", callId: "c-2", tool: "ask_question", output: { answer: "Blue", status: "answered" } }),
      ...text("0", "You picked Blue."),
      finish("stop"),
      event({ type: "turn.end", text: "You picked Blue." }),
    ])
  );
  const [edited, reply] = callsIn("u-2").slice(-2);
  expect(edited?.[0]).toBe("editMessage");
  expect(JSON.stringify(edited)).toContain("Answered: Blue");
  expect(JSON.stringify(edited)).not.toContain("eve_input:");
  expect(reply).toEqual(["postMessage", "You picked Blue."]);
});

test("a retry that starts in the middle of a streamed reply still posts the whole reply", async () => {
  const { event, finish, text } = stream();
  const items = [
    event({ type: "message.user", text: "hi", id: "m-3" }),
    ...text("0", "The answer ", "is long ", "and it streams."),
    finish("stop"),
    event({ type: "turn.end", text: "The answer is long and it streams." }),
  ];
  let reached: SegmentCheckpoint | undefined;
  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-3", begins: ["m-3"], channel: { name: "chat", offset: 0, state: threadState("u-3") } },
    of(items.slice(0, 3)),
    (checkpoint) => {
      reached = JSON.parse(JSON.stringify(checkpoint)) as SegmentCheckpoint;
    }
  );
  expect(reached).toMatchObject({ begun: true, offset: 3 });

  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-3", channel: { name: "chat", ...(reached as SegmentCheckpoint) } },
    of(items.slice(3))
  );
  expect(callsIn("u-3").at(-1)).toEqual(["editMessage", "The answer is long and it streams."]);
});

const translated = async (items: StreamItem[]) => {
  const events = [];
  for await (const event of sessionEvents({ sessionId: "s", turnId: "t", channel: { name: "chat", offset: 0 } }, of(items))) {
    events.push(event);
  }
  return events;
};

// A reader that keeps a text per part: each delta adds to it, and a completion replaces it.
const shownParts = (events: Awaited<ReturnType<typeof translated>>) => {
  const shown: Record<string, string> = {};
  for (const event of events) {
    if (event.type === "content.delta") shown[event.data.partId] = (shown[event.data.partId] ?? "") + event.data.delta;
    if (event.type === "content.completed") shown[event.data.partId] = String(event.data.value);
  }
  return shown;
};

test("model calls that end with tool calls and follow each other with no stream-start keep each call's narration", async () => {
  const { event, finish, text } = stream();
  const events = await translated([
    ...text("0", "Let me check."),
    finish("tool-calls"),
    ...text("0", "One more look."),
    finish("tool-calls"),
    ...text("0", "It is 21 degrees."),
    finish("stop"),
    event({ type: "turn.end", text: "It is 21 degrees." }),
  ]);

  expect(events.flatMap((event) => (event.type === "content.completed" ? [event.data] : []))).toEqual([
    { partId: "t:0:0", kind: "text", value: "Let me check.", phase: "narration" },
    { partId: "t:1:0", kind: "text", value: "One more look.", phase: "narration" },
    { partId: "t:2:0", kind: "text", value: "It is 21 degrees.", phase: "reply" },
  ]);
});

test("a reply of two parts that starts over leaves none of the dead attempt's text in either part", async () => {
  const { event, finish, model, text } = stream();
  const events = await translated([
    ...text("0", "Let me look. "),
    ...text("1", "It is "),
    model({ type: MODEL_RESTART }),
    ...text("0", "Looking it up. "),
    ...text("1", "It is ", "21 degrees."),
    finish("stop"),
    event({ type: "turn.end", text: "Looking it up. It is 21 degrees." }),
  ]);

  expect(shownParts(events)).toEqual({ "t:0:0": "", "t:0:1": "Looking it up. It is 21 degrees." });
});

test.each([
  ["fails", ({ event }: Stream) => [event({ type: "turn.error", message: "The model is down." })]],
  ["is cancelled", ({ event }: Stream) => [event({ type: "turn.cancelled" })]],
  [
    "asks a question",
    ({ event, finish }: Stream) => [
      finish("tool-calls"),
      event({ type: "tool.call", callId: "c-1", tool: "ask_question", input: { question: "Which city?" } }),
      event({ type: "question.asked", callId: "c-1", tool: "ask_question", question: { prompt: "Which city?" } }),
    ],
  ],
  [
    "waits for an approval",
    ({ event, finish }: Stream) => [
      finish("tool-calls"),
      event({ type: "tool.call", callId: "c-1", tool: "get_weather", input: { city: "Paris" } }),
      event({ type: "turn.paused", turnId: "t", awaiting: [{ interactionId: "c-1" }] }),
    ],
  ],
  ["asks to sign in", ({ event, finish }: Stream) => [finish("tool-calls"), event(signIn)]],
])("a call that starts over and then %s leaves none of the dead attempt's text in any part", async (_name, end) => {
  const items = stream();
  const { model, text } = items;
  const events = await translated([
    ...text("0", "Let me look. "),
    ...text("1", "It is "),
    model({ type: MODEL_RESTART }),
    ...text("0", "Looking it up. "),
    ...end(items),
  ]);

  expect(shownParts(events)).toEqual({ "t:0:0": "Looking it up. ", "t:0:1": "" });
});

test("a turn that fails posts a notice to the thread", async () => {
  const { event } = stream();
  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-4", begins: ["m-4"], channel: { name: "chat", offset: 0, state: threadState("u-4") } },
    of([event({ type: "message.user", text: "hi", id: "m-4" }), event({ type: "turn.error", message: "The model is down." })])
  );

  const [method, notice] = callsIn("u-4").at(-1) ?? [];
  expect(method).toBe("postMessage");
  expect(JSON.stringify(notice)).toContain("The model is down.");
});


const signIn = {
  type: "signin.asked",
  callId: "c-1",
  tool: "teve__tool",
  attemptId: "attempt-1",
  name: "tracker",
  displayName: "Tracker",
  url: "https://idp.test/authorize",
  userCode: "WDJB-MJHT",
  callbackUrl: "http://127.0.0.1:3000/eve/v1/connections/tracker/callback/attempt-1/token",
  principal: { type: "user", id: "alice" },
  principalId: "alice",
};

test("a sign-in in a direct message shows the link and the code, and the callback replaces them", async () => {
  const { event } = stream();
  const state = threadState("u-5");
  state.thread.isDM = true;
  const asked = await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-1", begins: ["m-1"], channel: { name: "chat", offset: 0, state } },
    of([
      event({ type: "message.user", text: "list my issues", id: "m-1" }),
      event({ type: "tool.call", callId: "c-1", tool: "teve__tool", input: { name: "tracker__list_issues" } }),
      event(signIn),
      event({ type: "turn.end", text: "never read" }),
    ])
  );

  expect(callsIn("u-5").at(-1)).toEqual([
    "postMessage",
    "Authorization required for Tracker.\n\nCode: WDJB-MJHT\n\nhttps://idp.test/authorize",
  ]);
  expect(asked.offset).toBe(3);
  const tables = asked.tables as { interactions: Record<string, { status: string; request: { kind: string } }> };
  expect(tables.interactions["attempt-1"]).toMatchObject({ status: "open", request: { kind: "sign-in" } });

  const { event: later } = stream();
  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-1", channel: { name: "chat", offset: 3, state: asked.state, tables: asked.tables } },
    of([
      later({ type: "signin.settled", attemptId: "attempt-1", name: "tracker", outcome: "accepted" }),
      later({ type: "tool.result", callId: "c-1", tool: "teve__tool", output: ["TEV-1"] }),
      later({ type: "turn.end", text: "You have one issue." }),
    ])
  );

  expect(callsIn("u-5").slice(-3)).toEqual([
    ["editMessage", "Tracker connected."],
    ["startTyping", "Connected. Resuming..."],
    ["postMessage", "You have one issue."],
  ]);
});

test("a sign-in in a shared thread keeps the link out of the thread", async () => {
  const { event } = stream();
  const asked = await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-1", begins: ["m-1"], channel: { name: "chat", offset: 0, state: threadState("u-6") } },
    of([event({ type: "message.user", text: "list my issues", id: "m-1" }), event(signIn)])
  );

  expect(callsIn("u-6").at(-1)).toEqual([
    "postMessage",
    "Authorization required for Tracker. Continue in a direct message with this agent.",
  ]);

  const { event: later } = stream();
  await deliverSegment(
    definition,
    { sessionId: "s", turnId: "m-1", channel: { name: "chat", offset: 2, state: asked.state, tables: asked.tables } },
    of([
      later({ type: "signin.settled", attemptId: "attempt-1", name: "tracker", outcome: "withdrawn", reason: "superseded-by-message" }),
      later({ type: "turn.end", text: "" }),
    ])
  );
  expect(callsIn("u-6").at(-1)).toEqual(["editMessage", "Tracker sign-in cancelled."]);
});

test("the browser's lines carry the sign-in as an interaction of its turn", () => {
  const { event } = stream();
  const lineOf = sessionLineTranslator("s");
  const lines = [
    event({ type: "message.user", text: "list my issues", id: "m-1" }),
    event(signIn),
    event({ type: "signin.settled", attemptId: "attempt-1", name: "tracker", outcome: "accepted" }),
  ].map((item) => lineOf(item));
  const facts = lines.flatMap((line) => (line !== undefined && "facts" in line ? line.facts : []));

  expect(facts.find((fact) => fact.type === "interaction.opened")?.data).toEqual({
    interactionId: "attempt-1",
    subject: { turnId: "turn_0" },
    audience: { principalIds: ["alice"] },
    request: {
      kind: "sign-in",
      prompt: "Authorization required for tracker",
      link: { url: "https://idp.test/authorize" },
      signIn: {
        name: "tracker",
        displayName: "Tracker",
        url: "https://idp.test/authorize",
        userCode: "WDJB-MJHT",
        callbackUrl: signIn.callbackUrl,
        principal: { type: "user", id: "alice" },
      },
    },
  });
  expect(facts.find((fact) => fact.type === "interaction.settled")?.data).toEqual({
    interactionId: "attempt-1",
    outcome: "accepted",
  });
});

test("dynamic definitions see the channel's metadata projection and the delivery origin", () => {
  expect(projectDynamicChannel(definition, { name: "chat", state: threadState("projected") }, false)).toEqual({
    name: "chat", kind: "channel:chat",
    metadata: { adapterName: "unit", channelId: "projected", isDM: false, threadId: "projected" },
  });
  const custom = { ...definition, metadata: () => ({ audience: "private", credentials: "secret", team: "A" }) };
  expect(projectDynamicChannel(custom, { name: "custom", state: {} }, false)).toEqual({
    name: "custom", kind: "channel:custom", metadata: { team: "A" },
  });
  expect(projectDynamicChannel(undefined, { name: "eve" }, false)).toEqual({ name: "eve", kind: "http", metadata: {} });
  expect(projectDynamicChannel(undefined, undefined, true)).toEqual({ name: null, kind: "schedule", metadata: {} });
  expect(projectDynamicChannel(undefined, undefined, false)).toEqual({ name: null, kind: "unknown", metadata: {} });
});

test("sessionLineTranslator with modelEvents emits at most one line per item and passes eve's StreamChecker", () => {
  const { event, model, finish } = stream();
  const lineOf = sessionLineTranslator("s", 0, { modelEvents: true });
  const checker = createStreamChecker();
  const lines: StoredLine[] = [];
  const check = (line: StoredLine) => {
    expect(checker.check(line, lines.length)).toEqual([]);
    lines.push(line);
  };
  check({ at: new Date(1000).toISOString(), facts: [{ type: "session.started", data: {} }] });

  const items: StreamItem[] = [
    event({ type: "message.user", id: "m-1", text: "hi", at: 1000 }),
    model({ type: "reasoning-start", id: "r0" }),
    model({ type: "reasoning-delta", id: "r0", delta: "First " }),
    model({ type: "text-start", id: "t0" }),
    model({ type: "text-delta", id: "t0", delta: "Dead " }),
    model({ type: MODEL_RESTART }),
    // Fallback without *-start: first delta opens the run and is held onto the second delta with kind.
    model({ type: "reasoning-delta", id: "r1", delta: "Second " }),
    model({ type: "reasoning-delta", id: "r1", delta: "thought." }),
    model({ type: "text-delta", id: "t1", delta: "Let me " }),
    model({ type: "text-delta", id: "t1", delta: "check." }),
    finish("tool-calls"),
    event({ type: "tool.call", callId: "c-1", tool: "get_weather", input: { city: "Paris" }, at: 1100 }),
    event({ type: "tool.result", callId: "c-1", output: { temp: 18 }, at: 1200 }),
    // Fallback with only a single delta and no *-start: content.completed still holds the text.
    model({ type: "text-delta", id: "t2", delta: "It is 18C." }),
    finish("stop"),
    event({ type: "turn.end", text: "It is 18C.", at: 1300 }),
  ];

  for (const item of items) {
    const line = lineOf(item);
    if (line !== undefined) check(line as StoredLine);
  }

  const progress = lines.flatMap((line) => ("progress" in line ? [line.progress] : []));
  expect(progress).toEqual([
    expect.objectContaining({ type: "content.delta", data: { partId: "turn_0:0:r:r0", delta: "First ", kind: "reasoning" } }),
    expect.objectContaining({ type: "content.delta", data: { partId: "turn_0:0:t0", delta: "Dead ", kind: "text" } }),
    expect.objectContaining({ type: "content.delta", data: { partId: "turn_0:1:r:r1", delta: "Second thought.", kind: "reasoning" } }),
    expect.objectContaining({ type: "content.delta", data: { partId: "turn_0:1:t1", delta: "Let me ", kind: "text" } }),
    expect.objectContaining({ type: "content.delta", data: { partId: "turn_0:1:t1", delta: "check." } }),
  ]);
  const facts = lines.flatMap((line) => ("facts" in line ? line.facts : [])) as { type: string; data: unknown }[];
  expect(facts.filter((f) => f.type === "model.settled").map((f) => f.data)).toEqual([
    { runId: "turn_0:run_0", outcome: "abandoned" },
    { runId: "turn_0:run_1", outcome: "completed", finishReason: "tool-calls" },
    { runId: "turn_0:run_2", outcome: "completed", finishReason: "stop" },
  ]);
  expect(facts.filter((f) => f.type === "content.completed").map((f) => f.data)).toEqual([
    expect.objectContaining({ kind: "reasoning", value: "Second thought.", phase: "narration" }),
    expect.objectContaining({ kind: "text", value: "Let me check.", phase: "narration" }),
    expect.objectContaining({ kind: "text", value: "It is 18C.", phase: "reply" }),
  ]);
});

test("sessionLineTranslator does not emit an answer delivery when a client-tool interaction settles", () => {
  const { event } = stream();
  const lineOf = sessionLineTranslator("s");
  const lines = [
    event({ type: "message.user", text: "run client tool", id: "m-1" }),
    event({
      type: "interaction.opened",
      interactionId: "client_tool_1",
      subject: { callId: "call-1" },
      request: { kind: "client-tool", prompt: "Run local tool" },
    }),
    event({
      type: "interaction.settled",
      interactionId: "client_tool_1",
      outcome: "accepted",
    }),
    event({ type: "turn.end", text: "Done." }),
  ].map((item) => lineOf(item));
  const facts = lines.flatMap((line) => (line !== undefined && "facts" in line ? line.facts : [])) as {
    type: string;
    data: Record<string, unknown>;
  }[];
  expect(facts.filter((f) => f.type === "delivery.admitted").map((f) => f.data.deliveryId)).toEqual(["m-1"]);
});
