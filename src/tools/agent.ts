import type { DynamicContext, DynamicModelSelection, ModelReasoning } from "../define.js";
import { AGENT_MODELS, agentModelSchema, agentTaskSchema, openAgentModelSchema, type AgentModelChoice } from "../execution/tasks/schema.js";
import { workflowTool } from "../sandbox/builtin-tools.js";
import { expectObjectRecord } from "../shared.js";

export type AgentToolModel = string | (DynamicModelSelection & { description: string });

export interface AgentToolResolvedModelSelection {
  readonly model: string;
  readonly reasoning: ModelReasoning;
  readonly modelContextWindowTokens?: number;
}

type AgentToolModelResult = string | DynamicModelSelection | null | undefined;

export type AgentToolModelResolver = (
  selection: AgentToolResolvedModelSelection,
  ctx: Omit<DynamicContext, "model">,
) => AgentToolModelResult | Promise<AgentToolModelResult>;

export type AgentToolModels = Readonly<Record<string, AgentToolModel>> | "*" | AgentToolModelResolver;

export interface AgentToolOptions {
  readonly models?: AgentToolModels;
}

const definition = workflowTool("agent", {
  description: [
    "Delegate an independent, self-contained subtask to a fresh copy of yourself sharing your tools and sandbox.",
    "Prefer doing routine file reads, targeted edits, and test runs directly; delegate only when isolated exploration or genuinely independent work saves effort.",
    "Specify the goal, expected output, and whether it may edit files (if so, give it a non-overlapping scope).",
  ].join(" "),
  inputSchema: agentTaskSchema,
  execute() { throw new Error("The session workflow runs agent."); },
});

/** Delegates a task to a copy of the root agent. */
export function agent(options?: AgentToolOptions): typeof definition {
  if (options === undefined) return definition;
  const config = expectObjectRecord(options, "agent options must be an object.");
  const unknown = Object.keys(config).filter((key) => key !== "models");
  if (unknown.length > 0) throw new TypeError(`agent options do not support ${unknown.join(", ")}.`);
  if (config.models === undefined) return definition;
  const configured = options.models!;
  const open = configured === "*" || typeof configured === "function";
  const choices = open ? undefined : Object.entries(expectObjectRecord(configured,
    'agent({ models }) requires "*", a resolver function, or a record of description strings, keyed by AI Gateway model ID, or { model, description, reasoning?, modelContextWindowTokens?, modelOptions? } entries.',
  )).map(([key, value]): AgentModelChoice => {
    const problem = `agent({ models }) needs a nonempty key, model ID and description for ${JSON.stringify(key)}.`;
    const option = typeof value === "string" ? { model: key, description: value } : expectObjectRecord(value, problem);
    const { description, ...selection } = option;
    if (!key.trim() || typeof description !== "string" || !description.trim() ||
        typeof selection.model !== "string" || !selection.model.trim()) throw new TypeError(problem);
    return { key, description, selection: { ...selection, model: selection.model } };
  });
  if (choices?.length === 0) throw new TypeError("agent({ models }) requires at least one model.");
  return Object.assign({}, definition, {
    description: [
      `Delegate an independent, self-contained subtask to a copy of yourself, optionally on another model${open ? " or reasoning effort" : ""}.`,
      "Prefer doing routine file reads, targeted edits, and test runs directly; delegate only when isolated exploration, a different model, or genuinely independent work saves effort.",
      `A task keeps the model${open ? " and reasoning effort" : ""} it started with.`,
      "Specify the goal, expected output, and whether it may edit files (if so, give it a non-overlapping scope).",
    ].join(" "),
    inputSchema: choices === undefined ? openAgentModelSchema() : agentModelSchema(choices),
    availableInSubagents: false,
    [AGENT_MODELS]: choices ?? configured,
  });
}

export default definition;
