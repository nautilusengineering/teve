import { createAnthropic } from "@ai-sdk/anthropic";

export interface AnthropicBody {
  model: string;
  max_tokens: number;
  stream?: boolean;
  system?: unknown;
  tools?: unknown;
  messages: unknown[];
  output_config?: { effort?: string; format?: { type: string; schema: unknown } };
  [key: string]: unknown;
}

const sse = (events: Record<string, unknown>[]) =>
  events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");

export function fakeAnthropic() {
  const bodies: AnthropicBody[] = [];
  const state = {
    answer: "ok",
    reads: true,
    fails: false,
    caches: true,
    down: false,
    toolCall: undefined as { name: string; input: unknown } | undefined,
  };
  const sizeOf = (body: AnthropicBody) => Math.ceil(JSON.stringify([body.system, body.tools, body.messages]).length / 4);
  const anthropic = createAnthropic({
    apiKey: "not-a-key",
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as AnthropicBody;
      bodies.push(body);
      if (body.stream !== true) {
        if (state.fails) {
          const error = { type: "error", error: { type: "invalid_request_error", message: "Anthropic refused the request." } };
          return new Response(JSON.stringify(error), { status: 400, headers: { "content-type": "application/json" } });
        }
        const text: Record<string, unknown>[] =
          state.toolCall !== undefined
            ? [{ type: "tool_use", id: "toolu_warm", ...state.toolCall }]
            : body.max_tokens === 0
              ? []
              : [{ type: "text", text: "{" }];
        const message = {
          id: "msg_warm",
          type: "message",
          role: "assistant",
          model: body.model,
          content: text,
          stop_reason: "max_tokens",
          stop_sequence: null,
          usage: {
            input_tokens: 4,
            cache_read_input_tokens: state.reads ? sizeOf(body) : 0,
            cache_creation_input_tokens: state.reads ? 0 : sizeOf(body),
            output_tokens: text.length,
          },
        };
        return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (state.down) {
        const error = { type: "error", error: { type: "overloaded_error", message: "Anthropic is overloaded." } };
        return new Response(JSON.stringify(error), { status: 529, headers: { "content-type": "application/json" } });
      }
      const usage = {
        input_tokens: 10,
        output_tokens: 1,
        ...(state.caches && { cache_creation_input_tokens: sizeOf(body), cache_read_input_tokens: 0 }),
      };
      const message = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
      const stream = sse([
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: state.answer } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]);
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const of = (marker: string) => bodies.filter((body) => JSON.stringify(body.messages).includes(marker));
  return {
    anthropic,
    bodies,
    state,
    turns: (marker: string) => of(marker).filter((body) => body.stream === true),
    warm: (marker: string) => of(marker).filter((body) => body.stream !== true),
  };
}
