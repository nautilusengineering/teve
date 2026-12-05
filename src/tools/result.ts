import type { JSONValue } from "ai";
import { fitStringPrefix, utf8Length } from "../shared.js";
import type { ToolDefinition } from "../define.js";
import { toolMediaHandle } from "../tool-media-ref.js";
import type { ToolClientOutput, ToolModelResult, ToolResultViews } from "../types.js";
import {
  defaultToolModelOutput,
  type ToolModelOutput,
  type ToolModelOutputContext,
} from "../vendor/eve/tools/model-output.js";

const RESULT_BYTES = 768 * 1024;
const CLIENT_TURN_BYTES = 2 * 1024 * 1024;
const MODEL_TURN_BYTES = 1536 * 1024;

export function isToolResultViews(output: unknown): output is ToolResultViews {
  if (output === null || typeof output !== "object" || !("clientOutput" in output) ||
    output.clientOutput === undefined || !("modelOutput" in output)) return false;
  const model = output.modelOutput;
  if (model === null || typeof model !== "object" || !("type" in model) || !("value" in model)) return false;
  if (model.type === "content") {
    return Array.isArray(model.value) && model.value.every((part) => part !== null && typeof part === "object" &&
      (part.type === "text" && typeof part.text === "string" ||
        typeof part.mediaType === "string" && toolMediaHandle(part) !== undefined));
  }
  return model.type === "json" ? model.value !== undefined
    : (model.type === "text" || model.type === "error-text") && typeof model.value === "string";
}

const unavailable = (reason: "inline-limit" | "turn-limit" | "invalid-json"): ToolClientOutput => ({
  type: "result-unavailable",
  reason,
  message: "The tool finished, but its client result is unavailable.",
});

const modelError = (reason: string): ToolModelResult => ({
  type: "error-text",
  value: `The tool finished. ${reason}`,
});

function clientView(output: unknown): ToolClientOutput {
  try {
    const json = JSON.stringify(output ?? null);
    if (json === undefined) return unavailable("invalid-json");
    if (utf8Length(json) > RESULT_BYTES) return unavailable("inline-limit");
    return JSON.parse(json) as JSONValue;
  } catch {
    return unavailable("invalid-json");
  }
}

function modelView(projected: ToolModelOutput): ToolModelResult {
  if (projected.type === "content" && Array.isArray(projected.value) &&
    projected.value.some((part) => part?.type === "file")) {
    return modelError("Media from tools is not supported yet.");
  }
  if (projected.type === "content" && projected.value.every((part) => part.type === "text")) {
    return textView("text", projected.value.map((part) => part.text).join("\n"));
  }
  if (projected.type === "json") {
    const json = JSON.stringify({ type: "json", value: projected.value });
    if (utf8Length(json) > RESULT_BYTES) return modelError("Its model output exceeded 768 KiB.");
    const result = JSON.parse(json) as Extract<ToolModelResult, { type: "json" }>;
    return "value" in result ? result : modelError("Its model output was invalid.");
  }
  if ((projected.type === "text" || projected.type === "error-text") && typeof projected.value === "string") {
    return textView(projected.type, projected.value);
  }
  return modelError("Its model output was invalid.");
}

function textView(type: "text" | "error-text", value: string): ToolModelResult {
  const size = utf8Length(JSON.stringify({ type, value }));
  if (size <= RESULT_BYTES) return { type, value };
  const shorten = (end: number) => {
    const kept = value.slice(0, end);
    const omitted = size - utf8Length(JSON.stringify({ type, value: kept }));
    return { type, value: `${kept}\n[Tool output shortened by ${omitted} UTF-8 JSON bytes.]` };
  };
  return shorten(fitStringPrefix(value, RESULT_BYTES, (end) => utf8Length(JSON.stringify(shorten(end))) <= RESULT_BYTES));
}

export async function projectToolResult(
  definition: Pick<ToolDefinition, "toModelOutput">,
  output: unknown,
  context: Omit<ToolModelOutputContext, "defaultModelOutput">
): Promise<ToolResultViews> {
  const clientOutput = clientView(output);
  try {
    const projected = definition.toModelOutput
      ? await definition.toModelOutput(output, { ...context, defaultModelOutput: defaultToolModelOutput })
      : defaultToolModelOutput(output);
    return { clientOutput, modelOutput: modelView(projected) };
  } catch {
    return { clientOutput, modelOutput: modelError("Its model output could not be projected.") };
  }
}

/** Reserves space synchronously as each result arrives, in Temporal's recorded completion order. */
export function toolResultBudget(): (views: ToolResultViews, legacy?: boolean) => ToolResultViews {
  let clientBytes = 0;
  let modelBytes = 0;
  return ({ clientOutput, modelOutput }, legacy) => {
    const clientLimit = legacy ? 128 * 1024 : CLIENT_TURN_BYTES;
    const modelLimit = legacy ? 256 * 1024 : MODEL_TURN_BYTES;
    const clientSize = utf8Length(JSON.stringify(clientOutput));
    if (clientBytes + clientSize > clientLimit) {
      clientOutput = unavailable("turn-limit");
      if (legacy) clientBytes = clientLimit;
    } else {
      clientBytes += clientSize;
    }
    const modelSize = utf8Length(JSON.stringify(modelOutput));
    if (modelBytes + modelSize > modelLimit) {
      modelOutput = modelError("The turn reached its model output limit.");
      if (legacy) modelBytes = modelLimit;
    } else {
      modelBytes += modelSize;
    }
    return { clientOutput, modelOutput };
  };
}
