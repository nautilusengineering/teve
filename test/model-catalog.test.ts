import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetGatewayCatalog, gatewayContextWindow } from "../src/model-catalog.js";

const list = { data: [{ id: "acme/large", context_window: 200_000 }, { id: "acme/unknown-size" }, { context_window: 5 }] };

beforeEach(() => forgetGatewayCatalog());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("the worker reads a model's context window from the AI Gateway's list, and asks once", async () => {
  const fetched = vi.fn(async (_url: string) => Response.json(list));
  vi.stubGlobal("fetch", fetched);

  expect(await gatewayContextWindow("acme/large")).toBe(200_000);
  expect(await gatewayContextWindow("acme/unknown-size")).toBeUndefined();
  expect(await gatewayContextWindow("other/model")).toBeUndefined();
  expect(fetched).toHaveBeenCalledTimes(1);
  expect(String(fetched.mock.calls[0]?.[0])).toBe("https://ai-gateway.vercel.sh/v1/models");
});

test("a list that cannot be read gives no context window, and the worker asks again later", async () => {
  vi.useFakeTimers();
  const fetched = vi.fn(async () => new Response("no", { status: 503 }));
  vi.stubGlobal("fetch", fetched);
  const reasons: string[] = [];

  expect(await gatewayContextWindow("acme/large", (reason) => reasons.push(reason))).toBeUndefined();
  expect(reasons).toEqual(["The AI Gateway answered 503."]);
  expect(await gatewayContextWindow("acme/large")).toBeUndefined();
  expect(fetched).toHaveBeenCalledTimes(1);

  fetched.mockImplementation(async () => Response.json(list));
  vi.advanceTimersByTime(5 * 60_000);
  expect(await gatewayContextWindow("acme/large")).toBe(200_000);
  expect(fetched).toHaveBeenCalledTimes(2);

  fetched.mockImplementation(async () => new Response("no", { status: 503 }));
  vi.advanceTimersByTime(60 * 60_000);
  expect(await gatewayContextWindow("acme/large")).toBe(200_000);
});
