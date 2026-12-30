import type { DynamicModelSelection } from "../define.js";
import { AGENT_MODELS, agentModelSchema, agentTaskSchema, type AgentModelChoice } from "../execution/tasks/schema.js";
import { workflowTool } from "../sandbox/builtin-tools.js";
import { expectObjectRecord, expectOnlyKnownKeys } from "../shared.js";

type ModelOption = string | (DynamicModelSelection & { description: string });

const definition = workflowTool("agent", {
  description: "Delegate work to a copy of this agent. Pass a taskId to continue the same conversation.",
  inputSchema: agentTaskSchema,
  execute() { throw new Error("The session workflow runs agent."); },
});

/** Delegates a task to a copy of the root agent. */
export function agent(options?: { models: Readonly<Record<string, ModelOption>> }): typeof definition {
  if (options === undefined) return definition;
  const config = expectObjectRecord(options, "agent({ models }) needs an options object.");
  expectOnlyKnownKeys(config, ["models"], "Invalid agent options.");
  const entries = Object.entries(expectObjectRecord(config.models, "agent({ models }) needs a record of model options."));
  if (!entries.length) throw new TypeError("agent({ models }) requires at least one model.");
  const choices = entries.map(([key, value]): AgentModelChoice => {
    const problem = `agent({ models }) needs a nonempty key, model ID and description for ${JSON.stringify(key)}.`;
    const option = typeof value === "string" ? { model: key, description: value } : expectObjectRecord(value, problem);
    const { description, ...selection } = option;
    if (!key.trim() || typeof description !== "string" || !description.trim() ||
        typeof selection.model !== "string" || !selection.model.trim()) throw new TypeError(problem);
    return { key, description, selection: { ...selection, model: selection.model } };
  });
  return Object.assign({}, definition, {
    description: `${definition.description} A task keeps its starting model.`,
    inputSchema: agentModelSchema(choices),
    availableInSubagents: false,
    [AGENT_MODELS]: choices,
  });
}

export default definition;
