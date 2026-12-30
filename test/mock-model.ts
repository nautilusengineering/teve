import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";

type CallOptions = Parameters<MockLanguageModelV4["doStream"]>[0];
type Message = CallOptions["prompt"][number];
type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

const usageOf = (options: Pick<CallOptions, "prompt">) => {
  const total = Math.ceil(JSON.stringify(options.prompt).length / 4);
  return {
    inputTokens: { total, noCache: total, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
};

const finish = (unified: "stop" | "tool-calls" | "length", options: CallOptions): Part => ({
  type: "finish",
  finishReason: { unified, raw: undefined },
  usage: usageOf(options),
});

export const MODEL_WARNING = "This model ignores temperature.";

export const SUMMARY = "SUMMARY";
export const NO_SUMMARY = "no summary today";

export function createMockProvider(named: Record<string, { provider: string }> = {}) {
  let toolCalls = 0;
  let summaries = 0;
  const failed = new Set<string>();
  let current: CallOptions;
  const say = (text: string, id = "text"): Part[] => [
    { type: "text-start", id },
    ...text.split(/(?<= )/).map((delta): Part => ({ type: "text-delta", id, delta })),
    { type: "text-end", id },
    finish("stop", current),
  ];
  const callTool = (toolName: string, input: unknown): Part[] => [
    { type: "tool-call", toolCallId: `call-${++toolCalls}`, toolName, input: JSON.stringify(input) },
    finish("tool-calls", current),
  ];

  const userText = (last: Message | undefined) =>
    last?.role === "user" ? last.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") : "";

  const respond = (last: Message | undefined): Part[] => {
    if (last?.role === "tool") {
      const result = last.content.find((part) => part.type === "tool-result");
      return say(`Tool said: ${JSON.stringify(result?.output)}`);
    }
    const text = userText(last);
    if (text === "short answer limit" || text === "keep hitting limit") {
      return [...say("part ").slice(0, -1), finish("length", current)];
    }
    if (text.startsWith("Your previous response reached")) {
      if (current.prompt.some((entry) => userText(entry) === "keep hitting limit")) {
        return [...say("part ").slice(0, -1), finish("length", current)];
      }
      return say("two");
    }
    const city = /^weather in (.+)$/.exec(text)?.[1];
    if (city) return callTool("get_weather", { city });
    if (text === "bad input") return callTool("get_weather", { city: 5 });
    if (text === "time") return callTool("get_time", { zone: "UTC" });
    if (text === "skill") return callTool("load_skill", { name: "packing" });
    if (text === "fail") throw new Error("The model is down.");
    if (text.startsWith("parallel ")) {
      const calls = JSON.parse(text.slice(9)) as [string, unknown][];
      return [...calls.flatMap(([name, input]) => callTool(name, input).slice(0, -1)), finish("tool-calls", current)];
    }
    const scripted = /^call (\S+) (.+)$/s.exec(text);
    if (scripted) return callTool(scripted[1] as string, JSON.parse(scripted[2] as string));
    const said = /^say (.+)$/s.exec(text);
    if (said) return say(said[1] as string);
    const thought = (reasoning: string, reply: string, id?: string): Part[] => [
      { type: "reasoning-start", id: id ? `r-${id}` : "thought" },
      ...reasoning.split(/(?<= )/).map((delta): Part => ({ type: "reasoning-delta", id: id ? `r-${id}` : "thought", delta })),
      { type: "reasoning-end", id: id ? `r-${id}` : "thought" },
      ...say(reply, id),
    ];
    if (text === "think") return thought("The user wants a short answer.", "Done thinking.");
    // The first call of each of these streams part or all of its answer and then fails, as a dropped connection or
    // a lost worker does. The retry answers in full. The "anew" ones give the retry new part IDs, as a provider that
    // gives each response new item IDs does.
    const checking = (id?: string) => [...say("Let me check.", id).slice(0, -1), ...callTool("echo_value", { checked: true })];
    const thinkCheck = (id?: string): Part[] => [
      { type: "reasoning-start", id: id ? `r-${id}` : "thought" },
      { type: "reasoning-delta", id: id ? `r-${id}` : "thought", delta: "Checking " },
      { type: "reasoning-delta", id: id ? `r-${id}` : "thought", delta: "Paris weather." },
      { type: "reasoning-end", id: id ? `r-${id}` : "thought" },
      ...say("Let me check.", id).slice(0, -1),
      ...callTool("get_weather", { city: "Paris" }),
    ];
    const retries: Record<string, [answer: (retried: boolean) => Part[], streamed: (parts: Part[]) => Part[]]> = {
      "start over": [() => say("You said: start over"), (parts) => parts.slice(0, 3)],
      "start over after finish": [() => say("You said: start over after finish"), (parts) => parts],
      "think again": [(retried) => thought(retried ? "Second thought." : "First thought.", "Done thinking."), (parts) => parts.slice(0, 6)],
      "think and check again": [() => thinkCheck(), (parts) => parts.slice(0, 6)],
      "check again": [() => checking(), (parts) => parts.slice(0, 2)],
      "check twice": [() => checking(), (parts) => parts],
      "start over anew": [(retried) => say("You said: start over anew", retried ? "item-2" : "item-1"), (parts) => parts.slice(0, 3)],
      "check anew": [(retried) => checking(retried ? "item-2" : "item-1"), (parts) => parts.slice(0, 2)],
      "check anew twice": [(retried) => checking(retried ? "item-2" : "item-1"), (parts) => parts],
    };
    const retry = retries[text];
    if (retry !== undefined) {
      const [answer, streamed] = retry;
      if (failed.has(text)) return answer(true);
      failed.add(text);
      return [...streamed(answer(false)), { type: "error", error: "The connection reset." }];
    }
    return say(`You said: ${text}`);
  };

  const hang = (abortSignal: AbortSignal | undefined) =>
    new ReadableStream<Part>({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "text" });
        const writing = setInterval(() => controller.enqueue({ type: "text-delta", id: "text", delta: "still thinking " }), 100);
        const abort = () => {
          clearInterval(writing);
          controller.error(new DOMException("The call was aborted.", "AbortError"));
        };
        if (abortSignal?.aborted) abort();
        else abortSignal?.addEventListener("abort", abort, { once: true });
      },
    });

  const scripted = (identity: { provider?: string; modelId?: string } = {}) =>
    new MockLanguageModelV4({
      ...identity,
      doStream: async (options) => {
        current = options;
        if (userText(options.prompt.at(-1)) === "hang") return { stream: hang(options.abortSignal) };
        return {
          stream: convertArrayToReadableStream<Part>([
            {
              type: "stream-start",
              warnings: userText(options.prompt.at(-1)) === "warn" ? [{ type: "other", message: MODEL_WARNING }] : [],
            },
            ...respond(options.prompt.at(-1)),
          ]),
        };
      },
      doGenerate: async (options) => {
        if (JSON.stringify(options.prompt).includes(NO_SUMMARY)) throw new Error("The model cannot summarize.");
        return {
          content: [{ type: "text", text: `${SUMMARY} ${++summaries}` }],
          finishReason: { unified: "stop", raw: undefined },
          usage: usageOf(options),
          warnings: [],
        };
      },
    });
  const model = scripted();
  const vip = scripted();
  const models = Object.fromEntries(
    Object.entries(named).map(([modelId, { provider }]) => [modelId, scripted({ provider, modelId })])
  );
  return {
    model,
    vip,
    models,
    provider: new MockProviderV4({ languageModels: { mock: model, "mock-vip": vip, ...models } }),
  };
}
