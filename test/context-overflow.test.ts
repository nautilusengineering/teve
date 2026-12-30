import { expect, test } from "vitest";
import { isContextOverflow } from "../src/context-overflow.js";

test("recognizes provider codes and status-qualified context limit messages through wrappers", () => {
  expect(isContextOverflow(new Error("gateway", { cause: {
    data: { response: { error: { code: "context_length_exceeded" } } },
  } }))).toBe(true);
  expect(isContextOverflow({ statusCode: 400, message: "Your input exceeds the context window" })).toBe(true);
  expect(isContextOverflow({ statusCode: 413, responseBody: '{"error":{"message":"prompt is too long"}}' })).toBe(true);
});

test("does not infer overflow from status alone, untrusted text, output limits, or unrelated failures", () => {
  const cycle = new Error("prompt is too long");
  cycle.cause = cycle;
  for (const error of [
    cycle,
    { statusCode: 413, message: "image too large" },
    { statusCode: 400, message: "max_tokens exceeds maximum allowed output tokens" },
    { statusCode: 429, message: "maximum context length" },
    { statusCode: 400, responseBody: "prompt is too long" },
    { statusCode: 400, data: { request: { message: "input is too long" } } },
    "context_length_exceeded",
  ]) expect(isContextOverflow(error)).toBe(false);
});
