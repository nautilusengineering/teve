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

const finish = (unified: "stop" | "tool-calls", options: CallOptions): Part => ({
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
  let current: CallOptions;
  const say = (text: string): Part[] => [
    { type: "text-start", id: "text" },
    ...text.split(/(?<= )/).map((delta): Part => ({ type: "text-delta", id: "text", delta })),
    { type: "text-end", id: "text" },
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
    if (text === "think") {
      return [
        { type: "reasoning-start", id: "thought" },
        { type: "reasoning-delta", id: "thought", delta: "The user wants " },
        { type: "reasoning-delta", id: "thought", delta: "a short answer." },
        { type: "reasoning-end", id: "thought" },
        ...say("Done thinking."),
      ];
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
