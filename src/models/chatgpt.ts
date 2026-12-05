// Adapted from vercel/eve@3efb0aa, packages/eve/src/public/models/openai/chatgpt/{model,transport}.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE.
import { createOpenAI } from "@ai-sdk/openai";

/** Where the Codex CLI sends its model calls. OpenAI does not document the address. */
export const CHATGPT_CODEX_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses";

type Fetch = typeof globalThis.fetch;
type ResponsesModel = ReturnType<ReturnType<typeof createOpenAI>["responses"]>;
type CallOptions = Parameters<ResponsesModel["doStream"]>[0];

/** A sign-in to a ChatGPT plan for one request. */
export interface ChatGptToken {
  token: string;
  accountId?: string;
}

/** A faster tier of a model, where the model has it. `priority` is the tier that ChatGPT calls Fast. */
export type ChatGptServiceTier = "priority" | "ultrafast";

export interface ChatGptSubscriptionModelOptions {
  model: string;
  /**
   * The token of a request. With `rejected`, the backend answered 401 to the token that `request` returned,
   * so return a refreshed one. The request is then sent once more.
   */
  getToken(request: { reason: "request" | "rejected"; rejected?: string }): Promise<ChatGptToken>;
  /** Default: the model's standard tier. A call's own `providerOptions.openai.serviceTier` wins. */
  serviceTier?: ChatGptServiceTier;
  /** Called with each response, before its body is read. The `x-codex-*` headers carry the limits of the plan. */
  onResponse?(response: { status: number; headers: Headers }): void;
  originator?: string;
  endpoint?: string;
  fetch?: Fetch;
}

/**
 * Calls the Codex Responses backend using the worker's ChatGPT subscription credential. A rejected token
 * may be refreshed once.
 */
export function chatgptSubscriptionModel(options: ChatGptSubscriptionModelOptions): ResponsesModel {
  const slug = options.model.trim();
  if (slug.length === 0 || slug.includes("/")) {
    throw new Error(`A ChatGPT plan serves OpenAI models by their bare name, such as "gpt-6.2-sol". Got "${options.model}".`);
  }
  const model = createOpenAI({ apiKey: "chatgpt-subscription", fetch: codexFetch(options), name: "chatgpt" }).responses(slug);
  const prepare = (call: CallOptions) => codexCallOptions(call, options.serviceTier);
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    get supportedUrls() {
      return model.supportedUrls;
    },
    doGenerate: (call: CallOptions) => model.doGenerate(prepare(call)),
    doStream: (call: CallOptions) => model.doStream(prepare(call)),
  } as ResponsesModel;
}

/** A call as the Codex backend takes it: the system messages as `instructions`, no stored response, and no `maxOutputTokens`. */
export function codexCallOptions(call: CallOptions, serviceTier?: ChatGptServiceTier): CallOptions {
  const openai = call.providerOptions?.openai ?? {};
  const system = call.prompt.filter((message) => message.role === "system").map((message) => message.content);
  const { maxOutputTokens: _maxOutputTokens, ...rest } = call;
  return {
    ...rest,
    prompt: system.length === 0 ? call.prompt : call.prompt.filter((message) => message.role !== "system"),
    providerOptions: {
      ...call.providerOptions,
      openai: {
        ...(serviceTier !== undefined && { serviceTier }),
        ...openai,
        ...(system.length > 0 && { instructions: system.join("\n\n") }),
        // The backend stores nothing, so the reasoning of a step comes back encrypted and goes out with the next one.
        include: [...new Set([...(Array.isArray(openai.include) ? (openai.include as string[]) : []), "reasoning.encrypted_content"])],
        store: false,
      },
    },
  };
}

/** A `fetch` that sends a Responses request to the Codex backend with a plan's token, and asks for a new token once after a 401. */
export function codexFetch(options: Pick<ChatGptSubscriptionModelOptions, "getToken" | "onResponse" | "originator" | "endpoint" | "fetch">): Fetch {
  const send = options.fetch ?? fetch;
  const endpoint = options.endpoint ?? CHATGPT_CODEX_ENDPOINT;
  return async (input, given) => {
    const url = input instanceof Request ? input.url : input.toString();
    // The plan's token goes to the Codex backend only. Any other request leaves as the caller wrote it.
    if (!new URL(url).pathname.endsWith("/responses")) return await send(input, given);
    const target = endpoint;
    const init: RequestInit | undefined =
      given ?? (input instanceof Request ? { method: input.method, headers: input.headers, body: await input.text(), signal: input.signal } : undefined);
    const { body, session, collect } = codexBody(init?.body);
    const request = (token: ChatGptToken): RequestInit => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token.token}`);
      headers.set("originator", options.originator ?? "teve");
      if (token.accountId !== undefined) headers.set("chatgpt-account-id", token.accountId);
      else headers.delete("chatgpt-account-id");
      if (session !== undefined && !headers.has("session-id")) headers.set("session-id", session);
      return { ...init, headers, ...(body !== undefined && { body }) };
    };
    const done = async (response: Response) => {
      options.onResponse?.({ status: response.status, headers: response.headers });
      return collect && response.ok ? await collected(response) : response;
    };
    const token = await options.getToken({ reason: "request" });
    const first = await send(target, request(token));
    // A body that is a stream cannot be sent twice.
    if (first.status !== 401 || init?.body instanceof ReadableStream) return await done(first);
    await first.body?.cancel();
    return await done(await send(target, request(await options.getToken({ reason: "rejected", rejected: token.token }))));
  };
}

async function collected(response: Response): Promise<Response> {
  const items: unknown[] = [];
  let final: { output?: unknown[] } | undefined;
  for (const block of (await response.text()).split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data === "" || data === "[DONE]") continue;
    let event: { type?: string; item?: unknown; response?: { output?: unknown[] }; error?: unknown; message?: unknown; code?: unknown };
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    // The backend refused the request inside the stream. The caller gets the backend's own error, and no retry.
    if (event.type === "error") {
      const error = typeof event.error === "object" && event.error !== null ? event.error : { message: event.message, code: event.code };
      return Response.json({ error: { type: "invalid_request_error", ...error } }, { status: 400 });
    }
    if (event.type === "response.output_item.done" && event.item !== undefined) items.push(event.item);
    else if ((event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") && event.response !== undefined) {
      final = event.response;
    }
  }
  if (final === undefined) return Response.json({ error: { message: "The Codex backend ended the stream without a response.", type: "server_error" } }, { status: 502 });
  // The last event of a response that is not stored can have an empty `output`. The items came one by one before it.
  if (!Array.isArray(final.output) || final.output.length === 0) final.output = items;
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(JSON.stringify(final), { status: 200, headers });
}

function codexBody(body: unknown): { body?: string; session?: string; collect?: boolean } {
  if (typeof body !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const request = parsed as { input?: unknown; prompt_cache_key?: unknown; stream?: unknown };
  const session = typeof request.prompt_cache_key === "string" ? request.prompt_cache_key : undefined;
  const collect = request.stream !== true;
  let changed = collect;
  if (collect) request.stream = true;
  for (const item of Array.isArray(request.input) ? request.input : []) {
    if (typeof item === "object" && item !== null && "id" in item) {
      delete (item as { id?: unknown }).id;
      changed = true;
    }
  }
  return { ...(changed && { body: JSON.stringify(request) }), ...(session !== undefined && { session }), ...(collect && { collect }) };
}

/** The account of an access token, from its claim `chatgpt_account_id`. Undefined when the token has none. */
export function chatgptAccountId(accessToken: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    const auth = payload["https://api.openai.com/auth"] as { chatgpt_account_id?: unknown } | undefined;
    return typeof auth?.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined;
  } catch {
    return undefined;
  }
}
