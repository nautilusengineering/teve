import { ApplicationFailure } from "@temporalio/common";
import { gateway, type LanguageModelMiddleware } from "ai";
import type { WebSearchSelection } from "../vendor/eve/shared/web-search.js";
import { WEB_SEARCH_TOOL_ID } from "./provider-tool-id.js";

type Generate = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0];
type Model = Generate["model"];
type ModelParams = Generate["params"];
type ProviderTool = Extract<NonNullable<ModelParams["tools"]>[number], { type: "provider" }>;
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;

async function providerSearch(model: Pick<Model, "modelId" | "provider">, selection: WebSearchSelection) {
  const route = model.provider.toLowerCase();
  const modelId = model.modelId.toLowerCase();
  const isGateway = route.split(".")[0] === "gateway";
  const vendor = isGateway ? modelId.split("/")[0] : route.split(".")[0];
  let native: "openai" | "anthropic" | "google" | undefined;
  if (vendor === "openai" && (isGateway || route === "openai.responses")) native = "openai";
  if (vendor === "anthropic") native = "anthropic";
  if (vendor === "google" && !/(^|\/)gemini-(?:[12](?:[.-]|$)|pro(?:-vision)?$|robotics-er-1\.5(?:[.-]|$))/i.test(modelId)) native = "google";

  const backend = isGateway
    ? selection.provider === "native" ? native ?? selection.fallback : selection.provider
    : native;
  switch (backend) {
    case "anthropic": return (await import("@ai-sdk/anthropic")).anthropic.tools.webSearch_20250305();
    case "openai": return (await import("@ai-sdk/openai")).openai.tools.webSearch({});
    case "google": return (await import("@ai-sdk/google")).google.tools.googleSearch({});
    case "exa": return gateway.tools.exaSearch({ contents: { highlights: { maxCharacters: 1_000 } }, numResults: 10 });
    case "parallel": return gateway.tools.parallelSearch();
    case "browserbase": return gateway.tools.browserbaseSearch();
    case "tako": return gateway.tools.takoSearch();
  }
}

async function withSearch(model: Model, params: ModelParams) {
  const requested = params.tools?.find(
    (tool): tool is ProviderTool => tool.type === "provider" && tool.id === WEB_SEARCH_TOOL_ID
  );
  if (!requested) return undefined;

  const search = await providerSearch(model, requested.args as unknown as WebSearchSelection);
  const tools = params.tools?.filter((tool) => tool !== requested);
  const forced = params.toolChoice?.type === "tool" && params.toolChoice.toolName === requested.name;
  const toolChoice = forced || (params.toolChoice?.type === "required" && !tools?.length)
    ? { type: "auto" as const } : params.toolChoice;
  const without = { tools, toolChoice };
  if (!search) return { without };
  return {
    without,
    with: {
      ...params,
      tools: params.tools?.map((tool) => tool === requested ? {
        type: "provider" as const,
        name: requested.name,
        id: search.id,
        args: search.args,
      } : tool),
    },
  };
}

const searchTypes = new Set([
  "web_search", "web_search_20250305", "web_search_tool_result", "web_search_call.action.sources",
  "google_search", "parallel_search", "exa_search", "browserbase_search", "tako_search",
]);
const rejectedTypes = [
  /tool type ['"]([\w.-]+)['"] is not supported/i,
  /input tag ['"]([\w.-]+)['"] found using ['"]type['"] does not match/i,
  /invalid value: ['"]([\w.-]+)['"]/i,
];

const rejectsSearchInText = (text: string): boolean =>
  /web search is not supported for this request|invalid encrypted_content in (?:web_)?search_result block/i.test(text) ||
  rejectedTypes.some((pattern) => searchTypes.has(pattern.exec(text)?.[1]?.toLowerCase() ?? ""));

const rejectedImage = /image\s+dimensions?\s+exceed|at\s+most\s+\d+\s+image\s+blocks?|too\s+many\s+images?\b|maximum\s+(?:number\s+of\s+)?images?\b|image\s+exceeds\s+\d+(?:\.\d+)?\s*(?:[KM]i?B|bytes?)\s+maximum|could\s+not\s+process\s+image|image\s+is\s+corrupt|invalid[\s_]image|unsupported[\s_]image|image_too_large|image_parse_error/i;
const outputLimit = /\b(?:max_tokens|max_completion_tokens|max_output_tokens|maxOutputTokens|output tokens?)\b["'\s:]*(?:[\d,]+\s*)?(?:(?:must be\s+)?(?:<=|>|at most|less than or equal to)|(?:exceeds (?:the )?)?maximum(?:\s+of)?|limit(?:\s+of)?|cannot exceed|max(?:imum)?\s+value\s+is|up to)\s*(\d{1,3}(?:,\d{3})+|\d+)(?!\w|[.,]\d)/i;

type Rejection = "image" | "search" | number;

function rejection(error: unknown): Rejection | undefined {
  const seen = new Set<unknown>();
  const messages: string[] = [];
  const statuses = new Set<number>();
  const scan = (value: unknown, depth: number): void => {
    if (typeof value === "string") {
      messages.push(value);
      return;
    }
    if (typeof value !== "object" || value === null || depth > 10 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) scan(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    const code = record.statusCode ?? record.status;
    if (typeof code === "number") statuses.add(code);
    for (const key of ["message", "code", "type", "error", "data", "errors", "detail", "cause"]) {
      scan(record[key], depth + 1);
    }
    let body = record.responseBody;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
      }
    }
    scan(body, depth + 1);
  };
  scan(error, 0);
  const [status] = statuses;
  if (statuses.size > 1 || (status !== undefined && status !== 400 && status !== 413 && status !== 422)) return;
  const text = messages.join("\n");
  if (/context_length_exceeded|context (?:window|limit|length)|prompt is too long|content_filter|invalid_prompt|authentication_error|rate_limit_exceeded/i.test(text)) return;
  const search = rejectsSearchInText(text);
  const image = rejectedImage.test(text);
  const limit = outputLimit.exec(text)?.[1];
  if ((search && image) || (limit !== undefined && (search || image))) return;
  if (search) return "search";
  if (status === undefined) return;
  if (image) return "image";
  if (status === 413 || limit === undefined) return;
  const tokens = Number(limit.replaceAll(",", ""));
  if (Number.isSafeInteger(tokens) && tokens >= 256) return tokens;
}

function withoutImages(params: ModelParams): ModelParams | undefined {
  let removed = false;
  const omit = <T extends { type: string; mediaType?: string }>(part: T) => {
    if (part.type !== "file" || !/^image(?:\/|$)/i.test(part.mediaType ?? "")) return part;
    removed = true;
    return { type: "text" as const, text: "Omitted image rejected by the model provider." };
  };
  const prompt = params.prompt.map((message) => {
    if (message.role === "system") return message;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result" || part.output.type !== "content") return omit(part);
      return { ...part, output: { ...part.output, value: part.output.value.map(omit) } };
    });
    return { ...message, content } as typeof message;
  });
  return removed ? { ...params, prompt } : undefined;
}

function withoutSearchHistory(prompt: ModelParams["prompt"]): ModelParams["prompt"] {
  const next: ModelParams["prompt"] = [
    { role: "system", content: "The web_search tool is unavailable on this model. Use the remaining tools." },
  ];
  for (const message of prompt) {
    if (message.role === "assistant") {
      const content = message.content.map((part) => {
        if (part.type === "tool-call" && part.toolName === "web_search") {
          return { type: "text" as const, text: "[web_search call] " + JSON.stringify(part.input) };
        }
        if (part.type === "tool-result" && part.toolName === "web_search") {
          return { type: "text" as const, text: "[Previous web_search result omitted.]" };
        }
        return part;
      });
      next.push({ ...message, content });
    } else if (message.role === "tool") {
      const content = message.content.filter((part) => part.type !== "tool-result" || part.toolName !== "web_search");
      if (content.length) next.push({ ...message, content });
    } else next.push(message);
  }
  return next;
}

function rejected(reason: Rejection) {
  return reason === "search"
    ? ApplicationFailure.nonRetryable("The model provider rejected web search.", "ProviderWebSearchRejected")
    : ApplicationFailure.nonRetryable(
        reason === "image" ? "The model provider rejected image input." : "The model provider rejected the output token limit.",
        "ProviderRequestRejected"
      );
}

async function withRecovery<T>(
  model: Model, params: ModelParams, invoke: (current: ModelParams, retried: boolean) => PromiseLike<T>
): Promise<T> {
  const search = await withSearch(model, params);
  const initial = search?.with ?? (search ? { ...params, ...search.without } : params);
  let current = initial;
  let canDropSearch = search?.with !== undefined;
  let lowered = false;
  for (;;) {
    try {
      return await invoke(current, current !== initial);
    } catch (error) {
      if (params.abortSignal?.aborted || error instanceof ApplicationFailure) throw error;
      const reason = rejection(error);
      if (reason === undefined) throw error;
      if (reason === "image") {
        const stripped = withoutImages(current);
        if (!stripped) throw rejected(reason);
        current = stripped;
      } else if (reason === "search" && search && canDropSearch) {
        current = { ...current, ...search.without, prompt: withoutSearchHistory(current.prompt) };
        canDropSearch = false;
      } else if (typeof reason === "number" && !lowered && current.maxOutputTokens !== undefined && reason < current.maxOutputTokens) {
        current = { ...current, maxOutputTokens: reason };
        lowered = true;
      } else throw rejected(reason);
    }
  }
}

type StreamPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

function replayStream(
  reader: ReadableStreamDefaultReader<StreamPart>,
  prefix: StreamPart[],
  retried: boolean,
): ReadableStream<StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of prefix) controller.enqueue(part);
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          reader.releaseLock();
          controller.close();
          return;
        }
        if (next.value.type === "error" && (retried || rejection(next.value.error) !== undefined)) throw next.value.error;
        controller.enqueue(next.value);
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        const reason = rejection(error);
        controller.error(reason !== undefined ? rejected(reason) : retried ? fallbackError(error) : error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

function fallbackError(error: unknown) {
  if (error instanceof Error) return error;
  const message = error !== null && typeof error === "object" && "message" in error ? error.message : error;
  return new Error(String(message), { cause: error });
}

async function recoverStream(result: StreamResult, retried: boolean): Promise<StreamResult> {
  const reader = result.stream.getReader();
  const prefix: StreamPart[] = [];
  try {
    while (prefix.length < 32) {
      const next = await reader.read();
      if (next.done) break;
      const part = next.value;
      if (part.type === "error" && (retried || rejection(part.error) !== undefined)) throw part.error;
      prefix.push(part);
      if (part.type !== "stream-start" && part.type !== "response-metadata" &&
          part.type !== "text-start" && part.type !== "reasoning-start" && part.type !== "raw") break;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    throw retried ? fallbackError(error) : error;
  }
  return { ...result, stream: replayStream(reader, prefix, retried) };
}

export function providerToolMiddleware(): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    async wrapStream({ model, params, doStream }) {
      return withRecovery(model, params, async (current, retried) =>
        recoverStream(await (current === params ? doStream() : model.doStream(current)), retried)
      );
    },
    async wrapGenerate({ model, params, doGenerate }) {
      return withRecovery(model, params, (current) => current === params ? doGenerate() : model.doGenerate(current));
    },
  };
}
