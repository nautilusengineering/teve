import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, jsonSchema, Output, streamText, wrapProvider } from "ai";
import { expect, test } from "vitest";
import { requestBodyMiddleware } from "../src/request-body.js";
import { inOrderOf } from "../src/schema-order.js";
import { createMockProvider } from "./mock-model.js";

function capturing() {
  const bodies: { output_config?: { format?: { schema?: unknown } } }[] = [];
  const provider = createAnthropic({
    apiKey: "not-a-key",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const error = { type: "error", error: { type: "invalid_request_error", message: "captured" } };
      return new Response(JSON.stringify(error), { status: 400, headers: { "content-type": "application/json" } });
    },
  });
  return { bodies, provider, sent: () => JSON.stringify(bodies.at(-1)?.output_config?.format?.schema) };
}

const SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    count: { type: "number", description: "How many." },
    tags: { type: "array", items: { type: "string", description: "One tag." }, description: "The tags." },
  },
  additionalProperties: false,
  required: ["count", "tags"],
  description: "A count.",
};

const stream = async (provider: ReturnType<typeof wrapProvider>, schema: Record<string, unknown>) => {
  const result = streamText({
    model: provider.languageModel("claude-sonnet-5-5"),
    prompt: "hi",
    output: Output.object({ schema: jsonSchema(schema) }),
    onError: () => undefined,
  });
  await result.consumeStream({ onError: () => undefined });
};

test("`inOrderOf` orders the keys as the caller did, and keeps every value of what was sent", () => {
  const given = { type: "object", properties: { a: { type: "string", minLength: 2, description: "d" } }, required: ["a"] };
  const sent = {
    description: "added",
    type: "object",
    properties: { a: { description: "d\nmin length: 2.", type: "string" } },
    additionalProperties: false,
    required: ["a"],
  };
  const ordered = inOrderOf(given, sent);
  expect(ordered).toEqual(sent);
  expect(JSON.stringify(ordered)).toBe(
    '{"type":"object","properties":{"a":{"type":"string","description":"d\\nmin length: 2."}},"required":["a"],"description":"added","additionalProperties":false}'
  );
  expect(inOrderOf(undefined, sent)).toEqual(sent);
  expect(JSON.stringify(inOrderOf([{ b: 1, a: 2 }], [{ a: 3, b: 4 }, { a: 5 }]))).toBe('[{"b":4,"a":3},{"a":5}]');
});

test("`@ai-sdk/anthropic` alone sends the schema in another key order", async () => {
  const { provider, sent } = capturing();
  await stream(provider, SCHEMA);
  expect(JSON.parse(sent())).toEqual(SCHEMA);
  expect(sent()).not.toBe(JSON.stringify(SCHEMA));
});

test("with the middleware, a streaming call and a call without a stream send the caller's schema text", async () => {
  const { bodies, provider, sent } = capturing();
  const wrapped = wrapProvider({ provider, languageModelMiddleware: [requestBodyMiddleware()] });

  await stream(wrapped, SCHEMA);
  expect(sent()).toBe(JSON.stringify(SCHEMA));

  await generateText({
    model: wrapped.languageModel("claude-sonnet-5-5"),
    prompt: "hi",
    maxRetries: 0,
    output: Output.object({ schema: jsonSchema(SCHEMA) }),
  }).catch(() => undefined);
  expect(bodies).toHaveLength(2);
  expect(sent()).toBe(JSON.stringify(SCHEMA));

  await stream(provider, SCHEMA);
  expect(sent()).not.toBe(JSON.stringify(SCHEMA));
});

test("the middleware keeps what the provider changed in a schema", async () => {
  const { provider, sent } = capturing();
  const wrapped = wrapProvider({ provider, languageModelMiddleware: [requestBodyMiddleware()] });
  const loose: Record<string, unknown> = { type: "object", properties: { name: { type: "string", minLength: 2 } }, required: ["name"] };

  await stream(wrapped, loose);
  expect(sent()).toBe(
    '{"type":"object","properties":{"name":{"type":"string","description":"min length: 2."}},"required":["name"],"additionalProperties":false}'
  );
});

test("a call with no schema, and a call to another provider's model, pass through", async () => {
  const { bodies, provider } = capturing();
  const wrapped = wrapProvider({ provider, languageModelMiddleware: [requestBodyMiddleware()] });
  await streamText({ model: wrapped.languageModel("claude-sonnet-5-5"), prompt: "hi", onError: () => undefined }).consumeStream({
    onError: () => undefined,
  });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.output_config).toBeUndefined();

  const mock = createMockProvider();
  const other = wrapProvider({ provider: mock.provider, languageModelMiddleware: [requestBodyMiddleware()] });
  const result = streamText({ model: other.languageModel("mock"), prompt: 'say {"count":1}', output: Output.object({ schema: jsonSchema(SCHEMA) }) });
  expect(await result.text).toBe('{"count":1}');
  expect(mock.model.doStreamCalls.at(-1)?.responseFormat).toEqual({ type: "json", schema: SCHEMA });
});
