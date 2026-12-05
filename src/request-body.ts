// Install this middleware closest to the Anthropic model so its request-body hook can preserve schema
// key order and set a zero-token keep-warm limit.
import type { LanguageModelMiddleware } from "ai";
import { isKeepWarm, keepWarmBody, withoutTeveOptions } from "./keep-warm.js";
import { createLogger } from "./sandbox/shims/logging.js";
import { withCallersOrder } from "./schema-order.js";

const log = createLogger("request-body");

type RequestBody = Record<string, unknown>;
type TransformRequestBody = (body: RequestBody, betas: Set<string>) => RequestBody;

interface AnthropicModel {
  provider?: unknown;
  config?: { transformRequestBody?: TransformRequestBody } | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasBodyHook = (model: AnthropicModel): model is AnthropicModel & { provider: string; config: Record<string, unknown> } =>
  typeof model.provider === "string" && model.provider.includes("anthropic") && isRecord(model.config);

export const takesKeepWarm = (model: unknown): boolean => {
  const candidate = model as AnthropicModel | null;
  return typeof candidate === "object" && candidate !== null && hasBodyHook(candidate) && candidate.provider.split(".")[0] === "anthropic";
};

const notSent = () => ({
  content: [],
  finishReason: { unified: "other" as const, raw: "keep-warm-not-sent" },
  usage: {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  },
  warnings: [],
});

export function requestBodyMiddleware(): LanguageModelMiddleware {
  const warned = new Set<string>();
  const changing = (model: AnthropicModel, change: (body: RequestBody) => RequestBody) => {
    if (!hasBodyHook(model)) return undefined;
    const config = model.config as NonNullable<AnthropicModel["config"]>;
    const seen = { hook: false };
    const prior = config.transformRequestBody;
    const own = Object.create(model) as AnthropicModel;
    Object.defineProperty(own, "config", {
      value: {
        ...config,
        transformRequestBody: (body: RequestBody, betas: Set<string>) => {
          seen.hook = true;
          return change(prior?.call(config, body, betas) ?? body);
        },
      },
    });
    return { own, seen };
  };
  const check = (seen: { hook: boolean }, missed: string) => {
    if (seen.hook || warned.has(missed)) return;
    warned.add(missed);
    log.warn(`${missed}: this version of @ai-sdk/anthropic did not call transformRequestBody.`);
  };
  const NO_ORDER = "teve could not put the schema of a structured answer in the caller's key order";
  const NO_KEEP_WARM = "teve could not send a keep-warm request with no room for an answer, so the request asked for one token";
  const schemaOf = (params: { responseFormat?: { type: string; schema?: unknown } }) =>
    params.responseFormat?.type === "json" ? params.responseFormat.schema : undefined;

  return {
    specificationVersion: "v4",
    async wrapStream({ doStream, params, model }) {
      const given = schemaOf(params);
      const call = given === undefined ? undefined : changing(model as AnthropicModel, (body) => withCallersOrder(body, given));
      if (call === undefined) return doStream();
      const result = await (call.own as typeof model).doStream(params);
      check(call.seen, NO_ORDER);
      return result;
    },
    async wrapGenerate({ doGenerate, params, model }) {
      const given = schemaOf(params);
      const ordered = (body: RequestBody) => (given === undefined ? body : withCallersOrder(body, given));
      if (isKeepWarm(params)) {
        const call = takesKeepWarm(model) ? changing(model as AnthropicModel, (body) => keepWarmBody(ordered(body))) : undefined;
        if (call === undefined) return notSent();
        const result = await (call.own as typeof model).doGenerate(withoutTeveOptions(params));
        check(call.seen, NO_KEEP_WARM);
        return result;
      }
      const call = given === undefined ? undefined : changing(model as AnthropicModel, ordered);
      if (call === undefined) return doGenerate();
      const result = await (call.own as typeof model).doGenerate(params);
      check(call.seen, NO_ORDER);
      return result;
    },
  };
}
