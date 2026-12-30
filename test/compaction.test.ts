import type { ModelMessage } from "ai";
import { describe, expect, test } from "vitest";
import {
  afterCompaction,
  carriedCompaction,
  CHECKPOINT_MARKER,
  CompactionOverLimitError,
  compactionLimits,
  compactMessages,
  createCompactionPrompt,
  estimateTokens,
  inputTokenCount,
  RESUMPTION_MESSAGE,
  shouldCompact,
  withMeasurement,
} from "../src/compaction.js";

const user = (content: string): ModelMessage => ({ role: "user", content });
const assistant = (content: string): ModelMessage => ({ role: "assistant", content });
const words = (word: string, chars: number) => `${word} `.repeat(Math.ceil(chars / (word.length + 1))).slice(0, chars);

const toolRound = (id: string, output: string): ModelMessage[] => [
  { role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "search", input: { query: id } }] },
  { role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: "search", output: { type: "text", value: output } }] },
];

const conversation = (): ModelMessage[] => [
  ...Array.from({ length: 10 }, (_, index) => [
    user(`question ${index} ${words("alpha", 480)}`),
    assistant(`answer ${index} ${words("beta", 480)}`),
  ]).flat(),
  user("the last question"),
];

const limits = compactionLimits({ threshold: 0.5, contextWindow: 4_000 });
const summarize = async () => "the summary";

describe("when a session compacts", () => {
  test("the limits come from the context window, or from 100,000 tokens when nobody knows it", () => {
    expect(limits).toEqual({ threshold: 2_000, target: 2_000, summary: 4_000 });
    expect(compactionLimits({ threshold: 0.9, contextWindow: 200_000 })).toEqual({
      threshold: 180_000,
      target: 100_000,
      summary: 200_000,
    });
    expect(compactionLimits({ threshold: 0.9 })).toEqual({ threshold: 100_000, target: 50_000, summary: 100_000 });
    expect(compactionLimits({ threshold: 0.9, contextWindow: 1_000_000, summaryContextWindow: 128_000 }).summary).toBe(128_000);
    expect(compactionLimits({ threshold: 0.5, backgroundThreshold: 0.3, contextWindow: 200_000 }).background).toBe(60_000);
    expect(compactionLimits({ threshold: 0.5, backgroundThreshold: 0.3 }).background).toBe(60_000);
  });

  test("an estimate counts four bytes for a token, and an image by its kind", () => {
    expect(estimateTokens("abcd".repeat(100))).toBe(Math.ceil(402 / 4));
    expect(estimateTokens("é".repeat(100))).toBe(Math.ceil(202 / 4));
    expect(estimateTokens("漢".repeat(100))).toBe(Math.ceil(302 / 4));
    const image = { type: "file", mediaType: "image/png", data: "x".repeat(40_000) };
    expect(estimateTokens([image])).toBeLessThan(5_000);
    expect(estimateTokens([image])).toBeGreaterThan(4_784);
  });

  test("the count starts from what the provider reported and adds an estimate of the messages since", () => {
    const messages = conversation();
    expect(inputTokenCount(messages, {})).toBe(estimateTokens(messages));
    expect(inputTokenCount(messages, {}, 500)).toBe(estimateTokens(messages) + 500);

    const prompt = messages.slice(0, 19);
    const measured = withMeasurement({}, { inputTokens: 9_000, prompt, overhead: 500 });
    const ratio = 9_000 / (estimateTokens(prompt) + 500);
    expect(measured).toMatchObject({ inputTokens: 9_000, promptMessages: 19, estimateRatio: ratio });
    expect(inputTokenCount(messages, measured, 500)).toBe(9_000 + Math.ceil(estimateTokens(messages.slice(19), 1.6)));
    expect(inputTokenCount(messages.slice(0, 5), measured)).toBe(Math.ceil(estimateTokens(messages.slice(0, 5), 1.6)));
  });

  test("the ratio compares the provider's count with an estimate that has the instructions and the tools", () => {
    const measured = withMeasurement({}, { inputTokens: 15_020, prompt: [user("hi")], overhead: 15_000 });
    expect(measured.estimateRatio).toBeGreaterThan(0.9);
    expect(measured.estimateRatio).toBeLessThan(1.1);
  });

  test("a conversation under the threshold stays as it is, and one over it is compacted", () => {
    expect(shouldCompact(conversation().slice(0, 4), {}, limits)).toBe(false);
    expect(shouldCompact(conversation(), {}, limits)).toBe(true);
    expect(shouldCompact([user("hi")], { inputTokens: 1_900, promptMessages: 0 }, limits)).toBe(true);
    expect(shouldCompact([], {}, limits)).toBe(false);
  });
});

describe("a prepared compaction in the carried state", () => {
  const prefix = conversation();
  const prepared = (content: string) => ({ prefix, profile: "mock", outcome: { messages: [assistant(content)], stage: "tail" as const } });

  test("moves to the next run while the conversation starts with what it covers", () => {
    const messages = [...prefix, assistant("later")];
    expect(carriedCompaction(prepared("summary"), messages)).toEqual({
      messages: [assistant("summary")],
      stage: "tail",
      profile: "mock",
      covers: prefix.length,
    });
    expect(carriedCompaction(prepared("summary"), messages.slice(1))).toBeUndefined();
  });

  test("stays behind when it failed, is not ready, or is over 256 KiB", () => {
    expect(carriedCompaction({ prefix, profile: "mock", outcome: "failed" }, prefix)).toBeUndefined();
    expect(carriedCompaction({ prefix, profile: "mock" }, prefix)).toBeUndefined();
    expect(carriedCompaction(prepared("é".repeat(131_072)), prefix)).toBeUndefined();
  });
});

describe("a compaction", () => {
  test("puts a summary first and keeps the most recent messages word for word", async () => {
    const messages = conversation();
    const prompts: { system: string; prompt: string }[] = [];
    const result = await compactMessages(messages, { estimateRatio: 1 }, limits, async (prompt) => {
      prompts.push(prompt);
      return "the summary";
    });

    expect(result.stage).toBe("tail");
    expect(result.messages.slice(0, 2)).toEqual([user(CHECKPOINT_MARKER), assistant("the summary")]);
    const kept = result.messages.slice(2);
    expect(kept.length).toBeGreaterThan(1);
    expect(kept).toEqual(messages.slice(-kept.length));
    expect(kept.at(-1)).toBe(messages.at(-1));
    expect(estimateTokens(result.messages)).toBeLessThan(estimateTokens(messages) / 2);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.system).toContain("CONTEXT CHECKPOINT COMPACTION");
    expect(prompts[0]?.prompt).toContain("<previous-checkpoint>\n(none)\n</previous-checkpoint>");
    expect(prompts[0]?.prompt).toContain("### user\nquestion 0 alpha");
    expect(prompts[0]?.prompt).toContain("### user\nthe last question");
  });

  test("of a compacted conversation updates the earlier summary and keeps one marker", async () => {
    const first = await compactMessages(conversation(), {}, limits, summarize);
    const grown = [...first.messages, assistant(words("gamma", 6_000)), user(words("delta", 3_000)), assistant("ok"), user("next")];

    let asked = "";
    const second = await compactMessages(grown, {}, limits, async ({ prompt }) => {
      asked = prompt;
      return "the second summary";
    });

    expect(asked).toContain("<previous-checkpoint>\nthe summary\n</previous-checkpoint>");
    expect(asked.split("the summary")).toHaveLength(2);
    expect(second.messages.slice(0, 2)).toEqual([user(CHECKPOINT_MARKER), assistant("the second summary")]);
    expect(second.messages.filter((message) => message.content === CHECKPOINT_MARKER)).toHaveLength(1);
    expect(second.messages.at(-1)).toEqual(user("next"));
  });

  test("summarizes only older turns and preserves the active request, calls and exact tool outputs once", async () => {
    const active: ModelMessage[] = [
      user("publish the reviewed report"),
      ...toolRound("publish", "receipt:" + "x".repeat(6_000) + ":end"),
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "checking", providerOptions: { anthropic: { signature: "active" } } },
          { type: "tool-call", toolCallId: "verify", toolName: "verify", input: {} },
        ],
      },
      {
        role: "tool",
        content: [{
          type: "tool-result", toolCallId: "verify", toolName: "verify",
          output: { type: "json", value: { receipt: "verified", count: 1 } },
        }],
      },
    ];
    const prompts: string[] = [];
    const result = await compactMessages(
      [...conversation().slice(0, 20), ...active],
      { estimateRatio: 1 },
      { threshold: 5_000, target: 1_000, summary: 8_000 },
      async ({ prompt }) => {
        prompts.push(prompt);
        return { text: "Earlier work", finishReason: "stop" };
      }
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("question 0");
    expect(prompts[0]).not.toContain("publish");
    expect(prompts[0]).not.toContain("receipt:");
    expect(result.stage).toBe("tail");
    expect(result.messages).toEqual([user(CHECKPOINT_MARKER), assistant("Earlier work"), ...active]);
    for (const [index, message] of active.entries()) expect(result.messages[index + 2]).toBe(message);
  });

  test("keeps a fitting request beyond the tail budget even with a huge checkpoint", async () => {
    const request = user("entire document " + words("contract", 10_000));
    const result = await compactMessages(
      [...conversation(), request],
      { estimateRatio: 1 },
      { threshold: 4_000, target: 2_000, summary: 8_000 },
      async () => "summary ".repeat(4_000)
    );
    expect(result.messages.at(-1)).toBe(request);
    expect(result.messages[1]?.content).toContain("chars omitted");
    expect(shouldCompact(result.messages, { estimateRatio: 1 }, { ...limits, threshold: 4_000 })).toBe(false);
  });

  test("reserves space for another complete tool step including prompt overhead", async () => {
    const settings = { threshold: 5_000, target: 500, summary: 8_000 };
    const state = { estimateRatio: 1 };
    const step = toolRound("second", words("receipt", 4_000));
    const result = await compactMessages(
      [...conversation(), user("process the next item"), ...toolRound("first", words("receipt", 4_000)), ...step],
      state, settings, async () => "checkpoint ".repeat(4_000), 700
    );
    expect(result.messages.slice(-2)).toEqual(step);
    expect(estimateTokens(result.messages.slice(0, 2))).toBeLessThanOrEqual((settings.threshold - 700) / 2);
    expect(shouldCompact([...result.messages, ...step], state, settings, 700)).toBe(false);
  });

  test.each([
    ["length", "some unfinished work", "incomplete summary"],
    ["content-filter", "filtered output", "filtered"],
    ["tool-calls", "calling a tool", "incomplete summary"],
    ["error", "partial", "incomplete summary"],
    ["unknown", "partial", "incomplete summary"],
    ["stop", "  ", "empty summary"],
  ])("rejects an invalid summary with finish reason %s", async (finishReason, text, error) => {
    const messages = conversation();
    const before = structuredClone(messages);
    await expect(compactMessages(messages, {}, limits, async () => ({ text, finishReason }))).rejects.toThrow(error);
    expect(messages).toEqual(before);
  });

  test("does not issue a completed tool request again after dropping the entire tail", async () => {
    const messages = [...conversation(), user("publish it"), ...toolRound("publish", "already done")];
    const result = await compactMessages(messages, { lastStage: "text-tail" }, limits, async () =>
      ({ text: "Published.", finishReason: "other" })
    );
    expect(result.messages).toEqual([user(CHECKPOINT_MARKER), assistant("Published."), user(RESUMPTION_MESSAGE)]);
  });

  test("never keeps a tool result without the call that it answers", async () => {
    const messages = [
      ...conversation().slice(0, 12),
      user("look it up"),
      ...toolRound("a", words("one", 2_400)),
      ...toolRound("b", words("two", 1_200)),
    ];
    const result = await compactMessages(messages, {}, limits, summarize);

    const kept = result.messages.slice(2);
    const calls = new Set(
      kept.flatMap((message) =>
        message.role === "assistant" && typeof message.content !== "string"
          ? message.content.flatMap((part) => (part.type === "tool-call" ? [part.toolCallId] : []))
          : []
      )
    );
    const results = kept.flatMap((message) =>
      message.role === "tool" ? message.content.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : [])) : []
    );
    expect(results.length).toBeGreaterThan(0);
    for (const id of results) expect(calls.has(id)).toBe(true);
    expect(kept[0]?.role).not.toBe("tool");
  });

  test("shortens a long tool result and says so to the model", async () => {
    const messages = [...conversation().slice(0, 12), user("look it up"), ...toolRound("a", words("one", 9_000))];
    const result = await compactMessages(messages, {}, limits, summarize);

    const toolMessage = result.messages.find((message) => message.role === "tool");
    const output = toolMessage?.role === "tool" && toolMessage.content[0]?.type === "tool-result" ? toolMessage.content[0].output : undefined;
    expect(output).toMatchObject({ type: "text" });
    const value = (output as { value: string }).value;
    expect(value.length).toBeLessThanOrEqual(2_000);
    expect(value).toContain("[Truncated by teve: tool result reduced during context compaction.");
    expect(value).toContain("chars omitted");
  });

  test("puts the person's message back when the kept messages no longer hold it", async () => {
    const question = user("please research this for me");
    const rounds = Array.from({ length: 6 }, (_, index) => toolRound(`call-${index}`, words("found", 1_500))).flat();
    const result = await compactMessages([...conversation().slice(0, 8), question, ...rounds], {}, limits, summarize);

    expect(result.messages.filter((message) => message.content === question.content)).toHaveLength(1);
    expect(result.messages[2]).toBe(question);
    expect(result.messages.at(-1)?.role).toBe("tool");

    const legacy = await compactMessages([...conversation().slice(0, 8), question, ...rounds], {}, limits, summarize, 0, { legacy: true });
    expect(legacy.messages.at(-1)).toBe(question);
    expect(legacy.messages.at(-2)?.role).toBe("tool");
  });

  test("ends with a request to continue when the conversation ends with the model's own message", async () => {
    const messages = [...conversation(), assistant("the last answer")];
    const result = await compactMessages(messages, {}, limits, summarize);

    expect(result.messages.at(-1)).toEqual(user(RESUMPTION_MESSAGE));
    const again = await compactMessages([...result.messages, assistant(words("more", 9_000))], {}, limits, summarize);
    expect(again.messages.filter((message) => message.content === RESUMPTION_MESSAGE).length).toBeLessThanOrEqual(1);
  });

  test("keeps less when the compaction before it was not enough", async () => {
    const messages = [...conversation().slice(0, 12), user("look it up"), ...toolRound("a", words("one", 1_200)), assistant("found it"), user("thanks")];
    const kept = (await compactMessages(messages, {}, limits, summarize)).messages;
    expect(kept.some((message) => message.role === "tool")).toBe(true);

    const state = afterCompaction({}, "tail");
    const textOnly = await compactMessages(messages, state, limits, summarize);
    expect(textOnly.stage).toBe("text-tail");
    expect(textOnly.messages.some((message) => message.role === "tool")).toBe(false);
    expect(textOnly.messages.at(-1)).toEqual(user("thanks"));

    const summaryOnly = await compactMessages(messages, afterCompaction({}, "text-tail"), limits, summarize);
    expect(summaryOnly.stage).toBe("summary-only");
    expect(summaryOnly.messages).toEqual([user(CHECKPOINT_MARKER), assistant("the summary"), user("thanks")]);
  });

  test("keeps the stage of the last compaction for one model call", () => {
    const compacted = afterCompaction({ inputTokens: 5, promptMessages: 2, estimateRatio: 1.2 }, "tail");
    expect(compacted).toEqual({ estimateRatio: 1.2, lastStage: "tail" });

    const first = withMeasurement(compacted, { inputTokens: 700, prompt: [user("a")] });
    expect(first).toMatchObject({ lastStage: "tail", inputTokens: 700, promptMessages: 1 });
    const second = withMeasurement(first, { inputTokens: 800, prompt: [user("a"), assistant("b")] });
    expect(second.lastStage).toBeUndefined();
    expect(withMeasurement(second, { inputTokens: undefined, prompt: [] })).toBe(second);
  });

  test("cuts the middle out of a message that is longer than the window allows", async () => {
    const huge = user(`start of the request ${words("filler", 30_000)} end of the request`);
    const result = await compactMessages([user("hello"), assistant("hi"), huge], {}, limits, summarize);

    const last = result.messages.at(-1);
    const text = typeof last?.content === "string" ? last.content : "";
    expect(text).toContain("start of the request");
    expect(text).toContain("end of the request");
    expect(text).toContain("characters from the middle of this message were cut during context compaction");
    expect(estimateTokens(result.messages)).toBeLessThanOrEqual(limits.threshold);
  });

  test("fails when the summary alone cannot fit", async () => {
    const tiny = compactionLimits({ threshold: 0.001, contextWindow: 4_000 });
    await expect(compactMessages(conversation(), {}, tiny, summarize)).rejects.toBeInstanceOf(CompactionOverLimitError);
  });

  test("fails when the instructions and the tools leave no room for the conversation", async () => {
    const failed = compactMessages(conversation(), {}, limits, summarize, 5_000);
    await expect(failed).rejects.toBeInstanceOf(CompactionOverLimitError);
    await expect(failed).rejects.toThrow("leave only ~0 tokens for the conversation");

    const withOverhead = await compactMessages(conversation(), {}, limits, summarize, 600);
    const without = await compactMessages(conversation(), {}, limits, summarize);
    expect(withOverhead.messages.length).toBeLessThan(without.messages.length);
  });

  test("never leaves an empty message where a summary had no room", async () => {
    const small = compactionLimits({ threshold: 0.5, contextWindow: 400 });
    const result = await compactMessages(
      [user("hello"), assistant("hi"), user(words("request", 380))],
      {},
      small,
      async () => words("summary", 5_000)
    );

    expect(result.stage).toBe("summary-only");
    for (const message of result.messages) expect(message.content).not.toBe("");
    expect(result.messages[1]?.role).toBe("assistant");
    expect(estimateTokens(result.messages)).toBeLessThanOrEqual(Math.floor(small.threshold / 1.6));
  });

  test("asks for a summary with a request that fits the model that writes it", async () => {
    const mixed = compactionLimits({ threshold: 0.5, contextWindow: 400_000, summaryContextWindow: 4_000 });
    const long = Array.from({ length: 40 }, (_, index) => [user(words(`q${index}`, 4_000)), assistant(words(`a${index}`, 4_000))]).flat();
    let request = "";
    await compactMessages([...long, user("the end")], { inputTokens: 250_000, promptMessages: 81, estimateRatio: 1 }, mixed, async ({ prompt }) => {
      request = prompt;
      return "the summary";
    });

    expect(estimateTokens(request)).toBeLessThanOrEqual(mixed.summary);
    expect(request).toContain("### user\nthe end");
    expect(request).toMatch(/\(\d+ earlier messages are left out here\./);
    expect(request).not.toContain("q0 q0");
  });

  test("shortens the transcript for the summary when it is longer than the threshold", () => {
    const long = [user(words("first", 20_000)), assistant(words("second", 20_000)), user("the end")];
    const whole = createCompactionPrompt({ messages: long, previousCheckpoint: undefined });
    const fitted = createCompactionPrompt({ messages: long, previousCheckpoint: undefined, transcriptBudgetTokens: 2_000 });

    expect(fitted.prompt.length).toBeLessThan(whole.prompt.length / 2);
    expect(fitted.prompt).toContain("### user\nthe end");
  });

  test("strips prior reasoning blocks from kept tail messages while keeping text and tool calls intact", async () => {
    const messages: ModelMessage[] = [
      ...conversation().slice(0, 12),
      user("check the weather"),
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "stale thought", providerOptions: { anthropic: { signature: "sig-1" } } },
          { type: "tool-call", toolCallId: "call-w", toolName: "weather", input: { city: "Paris" } },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "call-w", toolName: "weather", output: { type: "text", value: "sunny" } }],
      },
      {
        role: "assistant",
        content: [{ type: "reasoning", text: "only reasoning", providerOptions: { anthropic: { signature: "sig-2" } } }],
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "second thought", providerOptions: { anthropic: { signature: "sig-3" } } },
          { type: "text", text: "It is sunny in Paris." },
        ],
      },
      user("thanks"),
    ];
    const result = await compactMessages(messages, { estimateRatio: 1 }, limits, summarize);

    expect(result.stage).toBe("tail");
    const kept = result.messages.slice(2);
    expect(
      kept.some(
        (message) =>
          message.role === "assistant" && Array.isArray(message.content) && message.content.some((part) => part.type === "reasoning")
      )
    ).toBe(false);
    expect(kept.slice(-5)).toEqual([
      user("check the weather"),
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call-w", toolName: "weather", input: { city: "Paris" } }],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "call-w", toolName: "weather", output: { type: "text", value: "sunny" } }],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "It is sunny in Paris." }],
      },
      user("thanks"),
    ]);
  });
});

test("provider options are invisible, even on nested parts, but tool payloads still count", () => {
  const providerOptions = { anthropic: { signature: "a".repeat(40_000) } };
  const message = (metadata: object) => [{
    role: "tool", ...metadata, content: [{
      type: "tool-result", ...metadata,
      output: { type: "content", ...metadata, value: [{ type: "text", text: "ok", ...metadata }] },
    }],
  }];
  const annotated = message({ providerOptions });
  const before = JSON.stringify(annotated);
  expect(estimateTokens(annotated)).toBe(estimateTokens(message({})));
  expect(JSON.stringify(annotated)).toBe(before);
  const payload = { type: "json", value: { providerOptions } };
  expect(estimateTokens([{ role: "tool", content: [{ type: "tool-result", output: payload }] }])).toBeGreaterThan(10_000);
  expect(estimateTokens([{ role: "assistant", content: [{ type: "text", text: "Done.", providerOptions }] }])).toBe(17);
});

test("dense tool results count more than prose and small values keep the original estimate", () => {
  const ids = "a1b2c3d4".repeat(500);
  expect(estimateTokens(toolRound("query", ids))).toBeGreaterThan(estimateTokens(toolRound("query", "a ".repeat(2000))) * 2);
  expect(estimateTokens([user("0123456789")])).toBe(estimateTokens([user("abcdefghij")]));
});

test("uses image dimensions for inline bytes and tagged data, with a conservative remote estimate", () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d494844520000023000000118", "hex");
  const pairs = [
    [{ type: "image", image: new Uint8Array(png) }, { type: "image" }, 200],
    [
      { type: "file", mediaType: "image/png", data: { type: "data", data: png.toString("base64") } },
      { type: "file", mediaType: "image/png" }, 200,
    ],
    [
      { type: "file", mediaType: "image/png", data: new URL("https://example.invalid/screenshot.png") },
      { type: "file", mediaType: "image/png" }, 4_784,
    ],
  ] as const;
  for (const [part, shell, tokens] of pairs) {
    const message = (value: unknown) => [{ role: "user", content: [value] }];
    expect(estimateTokens(message(part))).toBe(estimateTokens(message(shell)) + tokens);
  }
});

test("charges inline PDF bytes and known sandbox PDF pages", () => {
  const shell = { type: "file", mediaType: "application/pdf" };
  const inline = { ...shell, data: { type: "data", data: "QUJD".repeat(4_000) } };
  const sandbox = { ...shell, data: "eve-sandbox://file?path=%2Freport.pdf&type=application%2Fpdf&size=12000&pages=2" };
  expect(estimateTokens([inline])).toBe(estimateTokens([shell]) + 4_000);
  expect(estimateTokens([sandbox])).toBe(estimateTokens([shell]) + 6_000);
});

test("counts density and filters message annotations inside a request envelope", () => {
  const messages = [
    { role: "user", content: "a1b2c3d4".repeat(500), providerOptions: { synthetic: "x".repeat(50_000) } },
  ];
  expect(estimateTokens({ messages, tools: [] }) - estimateTokens({ messages: [], tools: [] }))
    .toBeCloseTo(estimateTokens(messages) - estimateTokens([]), 0);
});

test("bounds calibration for compaction checks and keeps the measured prefix", () => {
  const prompt = [user("word ".repeat(400))];
  const tail = [assistant("evidence and context ".repeat(60))];
  const next = [...prompt, ...tail];
  expect(inputTokenCount(prompt, {}, 50)).toBe(estimateTokens(prompt) + 50);
  for (const [inputTokens, scale] of [[30, 1], [50_000, 1.6]] as const) {
    const state = withMeasurement({}, { inputTokens, prompt, overhead: 50 });
    expect(inputTokenCount(next, state, 50)).toBe(inputTokens + Math.ceil(estimateTokens(tail, scale)));
  }
});
