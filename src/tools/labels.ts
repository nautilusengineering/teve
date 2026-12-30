import type { ToolDefinition } from "../define.js";

type Phase = "start" | "delta" | "complete";

export function toolLabels(definition: Pick<ToolDefinition, "label">, input: unknown, safe: (value: unknown) => boolean) {
  let current: string | undefined;
  const project = (phase: Phase, output: unknown) => {
    const labels = definition.label;
    const callback = labels && labels[phase];
    if (!callback) return;
    const value = Reflect.apply(callback, undefined, [structuredClone(input), structuredClone(output)]);
    if (typeof value !== "string") {
      void Promise.resolve(value).catch(() => undefined);
      return;
    }
    if (!safe(value)) return;
    const normalized = value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim();
    if (normalized && safe(normalized)) current = normalized.slice(0, 500);
  };
  return (phase: Phase, output?: unknown) => {
    try {
      project(phase, output);
    } catch {}
    return current && safe(current) ? current : undefined;
  };
}
