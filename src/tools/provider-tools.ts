import { AsyncLocalStorage } from "node:async_hooks";
import { gateway, type LanguageModelMiddleware } from "ai";
import type { ModelRetryState } from "../model-retry.js";
import type { WebSearchSelection } from "../vendor/eve/shared/web-search.js";
import { WEB_SEARCH_TOOL_ID } from "./provider-tool-id.js";

type Generate = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0];
type Model = Generate["model"];
type ModelParams = Generate["params"];
type ProviderTool = Extract<NonNullable<ModelParams["tools"]>[number], { type: "provider" }>;
export const providerAttempt = new AsyncLocalStorage<{
  state: ModelRetryState;
  initial: ModelRetryState["adjustment"];
  request?: ModelParams;
}>();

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

export type ProviderRejection = "image" | "search" | number;

export function providerRejection(error: unknown): ProviderRejection | undefined {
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

export function withoutImages(params: ModelParams): ModelParams | undefined {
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

function withoutSearchHistory(prompt: ModelParams["prompt"], notify: boolean): ModelParams["prompt"] {
  const next: ModelParams["prompt"] = notify ? [{
    role: "system",
    content: "The following tool is not available with the current model and has been removed: web_search. Proceed using the remaining tools or your training knowledge.",
  }] : [];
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

export function providerToolMiddleware(): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    async transformParams({ model, params }) {
      const attempt = providerAttempt.getStore();
      const state = attempt?.state;
      const search = await withSearch(model, params);
      let request = search?.with ?? (search ? { ...params, ...search.without } : params);
      if (state?.adjustment?.disabledSearch) {
        request = {
          ...params,
          ...search?.without,
          prompt: withoutSearchHistory(params.prompt, !attempt?.initial?.disabledSearch),
        };
      }
      if (state?.imageStripped) request = withoutImages(request) ?? request;
      if (attempt !== undefined) attempt.request = request;
      return request;
    },
  };
}
