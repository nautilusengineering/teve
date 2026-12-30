import { PROGRAM_LIMITS } from "../execution/code-mode/limits.js";
import { programDefinition, type ProgramOptions } from "../execution/code-mode/tool.js";

export interface WorkflowToolOptions {
  readonly maxSubagents?: number;
  readonly mode?: "task" | "execute";
  readonly tools?: boolean;
}

export interface WorkflowToolInput {
  readonly js: string;
}

/** Runs a model-written JavaScript program in the session workflow. */
export function workflow(options: WorkflowToolOptions = {}) {
  if (options === null || typeof options !== "object") throw new TypeError("workflow options must be an object.");
  const { maxSubagents = 100, mode = "task", tools } = options;
  if (tools !== undefined && typeof tools !== "boolean") throw new TypeError("workflow tools must be a boolean.");
  if (mode !== "task" && mode !== "execute") throw new TypeError('workflow mode must be "task" or "execute".');
  if (tools && mode !== "execute") throw new TypeError('workflow({ tools: true }) requires mode: "execute".');
  if (!Number.isSafeInteger(maxSubagents) || maxSubagents < 1 || maxSubagents > 128) {
    throw new TypeError("workflow maxSubagents must be an integer between 1 and 128.");
  }
  const program: ProgramOptions = { version: 1, mode, maxSubagents, ...(tools && { tools: true }) };
  return programDefinition(program, [
    "Run an isolated async JavaScript function body and return a JSON value.",
    mode === "task" ? "Returns a task receipt. The result arrives in a <task_result> message." :
      "Runs in the foreground and returns the result directly.",
    "Read ctx.agents for authorized targets. Use ctx.agent(name, { message, outputSchema?, files? }) to start a fresh agent. A configured root copy accepts model and, when offered, reasoning. Files are HTTPS references with mediaType and optional filename.",
    "Use ctx.ask({ prompt, title?, display?, options?, allowFreeform?, initialOptionId? }) for one question at a time, ctx.sleep(seconds) for a timer, and ctx.progress(update) for JSON progress.",
    ...(tools ? ["Use await tools.<name>(input) to call a tool. Use await search({ query }) to find tools in the current catalog. Approvals and sign-ins still apply."] : []),
    "Await every call. Use Promise.all for independent calls. Console logs are returned with the result when present.",
    `Limits: ${PROGRAM_LIMITS.source / 1024} KiB of source, ${PROGRAM_LIMITS.hostCalls} host calls, ${PROGRAM_LIMITS.concurrentCalls} concurrent calls, ${Math.min(maxSubagents, PROGRAM_LIMITS.hostCalls)} agents, and ${PROGRAM_LIMITS.elapsedMs / 60_000} minutes including waits.`,
  ].join(" "));
}
