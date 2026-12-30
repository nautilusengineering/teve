import { MODEL_REASONING_LEVELS, type DynamicModelSelection, type ModelReasoning } from "./define.js";
import { readJsonBody } from "./vendor/eve/internal/http/json-body.js";

const CATALOG_URL = "https://ai-gateway.vercel.sh/v1/models";
const FETCH_TIMEOUT_MS = 5_000;
const CATALOG_TTL_MS = 60 * 60_000;
const RETRY_AFTER_MS = 5 * 60_000;

interface GatewayModel {
  id: string;
  name: string;
  toolCapable: boolean;
  window?: number;
  efforts: unknown[];
}

let catalog: { models: GatewayModel[]; until: number; available: boolean } | undefined;
let loading: Promise<GatewayModel[]> | undefined;

async function fetchCatalog(): Promise<GatewayModel[]> {
  const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The AI Gateway answered ${response.status}.`);
  const body = await readJsonBody(response, 8 * 1024 * 1024);
  const data = body.kind === "json" ? (body.value as { data?: unknown } | null)?.data : undefined;
  if (!Array.isArray(data)) throw new Error("AI Gateway returned an invalid model catalog.");
  return data.flatMap((model): GatewayModel[] => {
    if (typeof model?.id !== "string" || !model.id.trim()) return [];
    const window = model.context_window;
    return [{
      id: model.id,
      name: typeof model.name === "string" ? model.name : model.id,
      toolCapable: model.type === "language" && Array.isArray(model.tags) && model.tags.includes("tool-use"),
      ...(typeof window === "number" && window > 0 && { window }),
      efforts: Array.isArray(model.reasoning_options) ? model.reasoning_options.flatMap((option: { type?: unknown; values?: unknown } | null) =>
        option?.type === "toggle" ? ["none"] : option?.type === "effort" && Array.isArray(option.values) ? option.values : [],
      ) : [],
    }];
  });
}

async function gatewayCatalog(report: (reason: string) => void) {
  if (catalog === undefined || Date.now() >= catalog.until) {
    loading ??= fetchCatalog().finally(() => {
      loading = undefined;
    });
    try {
      catalog = { models: await loading, until: Date.now() + CATALOG_TTL_MS, available: true };
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
      catalog = { models: catalog?.models ?? [], until: Date.now() + RETRY_AFTER_MS, available: false };
    }
  }
  return catalog;
}

export async function gatewayContextWindow(
  modelId: string,
  report: (reason: string) => void = () => undefined,
): Promise<number | undefined> {
  const { models } = await gatewayCatalog(report);
  return models.find(({ id }) => id === modelId)?.window;
}

const normalizeModelName = (name: string) => name.toLowerCase().replace(/[^a-z0-9.]+/gu, " ").trim();

export async function resolveDelegatedGatewayModel(
  model: string, reasoning: ModelReasoning | undefined, tool: string,
): Promise<DynamicModelSelection> {
  const query = model.trim();
  const exactIdOrInherit = "using an exact AI Gateway model ID, or omit model to use your current model.";
  const fail = (message: string, retry: string): never => {
    throw new Error(`${message} Retry ${tool} without taskId ${retry}`);
  };
  if (!query) return fail("Model must be a non-empty string.", exactIdOrInherit);
  if (query.length > 160) return fail("Model query is too long (maximum 160 characters).", exactIdOrInherit);
  const catalog = await gatewayCatalog(() => {});
  if (!catalog.available || catalog.models.length === 0) {
    return fail(`Could not resolve model "${query}" because the AI Gateway model catalog is unavailable.`,
      "later, or omit model to use your current model.");
  }
  const normalized = normalizeModelName(query);
  const exact = catalog.models.find(({ id }) => id.toLowerCase() === query.toLowerCase());
  const eligible = catalog.models.filter(({ toolCapable }) => toolCapable);
  const byName = !normalized || query.includes("/") ? [] : eligible.filter(({ id, name }) =>
    [id, id.split("/").at(-1)!, name].some((label) => normalizeModelName(label) === normalized));
  const matches = byName.length > 0 || !normalized || query.includes("/") ? byName : eligible.filter(({ id, name }) => {
    const tokens = new Set(normalizeModelName(`${id} ${name}`).split(" "));
    return normalized.split(" ").every((token) => tokens.has(token));
  });
  if (exact === undefined && matches.length > 1) {
    return fail(`Model "${query}" matched multiple AI Gateway models:\n${matches.slice(0, 8).map(({ id }) => id).join("\n")}`,
      "using one of these exact model IDs, or omit model to use your current model.");
  }
  const selected = exact ?? matches[0];
  if (selected === undefined) {
    return fail(`Unknown AI Gateway model "${query}". No similar tool-capable language models were found.`, exactIdOrInherit);
  }
  const { id, toolCapable, efforts, window } = selected;
  if (!toolCapable) {
    return fail(`Model "${id}" is not a tool-capable language model and cannot run an agent session.`,
      "using a tool-capable AI Gateway model ID, or omit model to use your current model.");
  }
  const supported = MODEL_REASONING_LEVELS.slice(1).filter((level) => efforts.includes(level));
  if (reasoning !== undefined && reasoning !== "provider-default" && !supported.includes(reasoning)) {
    return supported.length === 0
      ? fail(`Model "${id}" does not support configurable reasoning effort (got "${reasoning}").`,
          "without reasoning, or choose a model that supports reasoning.")
      : fail(`Model "${id}" does not support reasoning effort "${reasoning}". Supported reasoning levels: ${supported.join(", ")}.`,
          "using a supported reasoning level, or omit reasoning for the default.");
  }
  return {
    model: id,
    reasoning: reasoning ?? "provider-default",
    ...(window !== undefined && Number.isSafeInteger(window) && { modelContextWindowTokens: window }),
  };
}

export function forgetGatewayCatalog(): void {
  catalog = undefined;
  loading = undefined;
}
