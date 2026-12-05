import { expect, test, vi } from "vitest";
import { chatgptAccountId, chatgptSubscriptionModel, CHATGPT_CODEX_ENDPOINT, codexFetch } from "../src/models/chatgpt.js";

const sse = (events: unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream", "x-codex-primary-used-percent": "40" } });

const completed = (output: unknown[]) => ({
  type: "response.completed",
  response: { id: "resp_1", object: "response", created_at: 1, model: "gpt-6.2-sol", status: "completed", output, usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } },
});
const message = { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
const token = { token: "access", accountId: "acct" };

test("a request goes to the Codex backend with the plan's token, and without the ID of an input item", async () => {
  const sent = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => sse([completed([message])]));
  const seen: number[] = [];
  const send = codexFetch({ getToken: async () => token, fetch: sent as typeof fetch, onResponse: ({ headers }) => seen.push(Number(headers.get("x-codex-primary-used-percent"))) });

  const body = { model: "gpt-6.2-sol", stream: true, prompt_cache_key: "session-1", input: [{ type: "reasoning", id: "rs_1", encrypted_content: "x" }, { role: "user", content: "hi" }] };
  const response = await send("https://api.openai.com/v1/responses", { method: "POST", headers: { authorization: "Bearer placeholder" }, body: JSON.stringify(body) });

  const [url, init] = sent.mock.calls[0]!;
  expect(url).toBe(CHATGPT_CODEX_ENDPOINT);
  const headers = new Headers(init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access");
  expect(headers.get("chatgpt-account-id")).toBe("acct");
  expect(headers.get("originator")).toBe("teve");
  expect(headers.get("session-id")).toBe("session-1");
  expect(JSON.parse(String(init?.body)).input).toEqual([{ type: "reasoning", encrypted_content: "x" }, { role: "user", content: "hi" }]);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(seen).toEqual([40]);
});

test("a 401 asks for a refreshed token and sends the request once more", async () => {
  const sent = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
    new Headers(init?.headers).get("authorization") === "Bearer old" ? new Response("no", { status: 401 }) : sse([completed([message])])
  );
  const asks: string[] = [];
  const send = codexFetch({
    fetch: sent as typeof fetch,
    getToken: async ({ reason, rejected }) => {
      asks.push(`${reason}:${rejected ?? ""}`);
      return { token: reason === "rejected" ? "new" : "old" };
    },
  });
  const response = await send("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ stream: true, input: [] }) });
  expect(response.status).toBe(200);
  expect(asks).toEqual(["request:", "rejected:old"]);
  expect(sent).toHaveBeenCalledTimes(2);
});

test("a call that asks for no stream is sent as a stream, and gets the response of its last event", async () => {
  const sent = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => sse([{ type: "response.output_item.done", item: message }, completed([])]));
  const model = chatgptSubscriptionModel({ model: "gpt-6.2-sol", serviceTier: "ultrafast", getToken: async () => token, fetch: sent as typeof fetch });

  const result = await model.doGenerate({
    prompt: [
      { role: "system", content: "You are Marlin." },
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ],
    maxOutputTokens: 100,
  } as never);

  expect(result.content).toMatchObject([{ type: "text", text: "OK" }]);
  const body = JSON.parse(String(sent.mock.calls[0]![1]?.body));
  expect(body).toMatchObject({ stream: true, store: false, instructions: "You are Marlin.", service_tier: "ultrafast", include: ["reasoning.encrypted_content"] });
  expect(body.max_output_tokens).toBeUndefined();
  expect(JSON.stringify(body.input)).not.toContain("You are Marlin.");
});

test("a model name with a provider is refused, and an access token gives its account", () => {
  expect(() => chatgptSubscriptionModel({ model: "openai/gpt-6.2-sol", getToken: async () => token })).toThrow("bare name");
  const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-9" } })).toString("base64url");
  expect(chatgptAccountId(`h.${claims}.s`)).toBe("acct-9");
  expect(chatgptAccountId("not-a-token")).toBeUndefined();
});

test("the token goes to the Codex backend only, and an error inside a stream keeps its message", async () => {
  const sent = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("ok"));
  const asked = vi.fn(async () => token);
  const send = codexFetch({ getToken: asked, fetch: sent as typeof fetch });
  await send("https://example.com/v1/files", { method: "POST", headers: { "x-own": "1" }, body: "{}" });
  expect(asked).not.toHaveBeenCalled();
  expect(new Headers(sent.mock.calls[0]![1]?.headers).get("authorization")).toBeNull();

  sent.mockImplementationOnce(async () => sse([completed([message])]));
  await send(new Request("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ stream: true, input: [] }) }));
  expect(sent.mock.calls[1]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ stream: true, input: [] }) });

  sent.mockImplementationOnce(async () => sse([{ type: "error", error: { message: "The model is not available.", code: "model_not_found" } }]));
  const refused = await send("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ input: [] }) });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: { message: "The model is not available.", code: "model_not_found" } });
});
