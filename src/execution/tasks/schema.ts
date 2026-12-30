import { MODEL_REASONING_LEVELS, type DynamicModelSelection } from "../../define.js";
import type { AgentToolModelResolver } from "../../tools/agent.js";
import { TASK_ID_INPUT_DESCRIPTION } from "./render.js";

export const agentTaskSchema = {
    type: "object",
    properties: {
      message: { type: "string", description: "Self-contained instructions for the agent." },
      taskId: { type: "string", description: TASK_ID_INPUT_DESCRIPTION },
    },
    required: ["message"],
    additionalProperties: false,
  };

export const AGENT_MODELS = Symbol.for("teve.agent-models");
export type AgentModelChoice = { key: string; description: string; selection: DynamicModelSelection };
export const agentModels = (tool: object) =>
  (tool as { [AGENT_MODELS]?: AgentModelChoice[] | "*" | AgentToolModelResolver })[AGENT_MODELS];

export const EXPLICIT_AGENT_REASONING = MODEL_REASONING_LEVELS.slice(1);

export function openAgentModelSchema() {
  return {
    ...agentTaskSchema,
    properties: {
      ...agentTaskSchema.properties,
      message: { type: "string", description: "The message to send to the agent, with everything it needs to do the work." },
      model: {
        type: "string",
        description: 'AI Gateway model ID or model name for a new task (for example, "anthropic/claude-opus-5.5" or "opus 5.5"). Omit it to use your current model. Omit it when continuing a task.',
      },
      reasoning: {
        type: "string",
        enum: EXPLICIT_AGENT_REASONING,
        description: "Reasoning effort for a new task. Omit it for the default reasoning effort. Omit it when continuing a task.",
      },
    },
  };
}

export function agentModelSchema(models: readonly { key: string; description: string }[]) {
  return {
    ...agentTaskSchema,
    properties: {
      ...agentTaskSchema.properties,
      message: { type: "string", description: "The message to send to the agent, with everything it needs to do the work." },
      model: {
        type: "string",
        enum: models.map(({ key }) => key),
        description: [
          "Model for a new task. Omit it to use your current model. When continuing a task, omit it or use the task's original model. Models:",
          ...models.map(({ key, description }) => `${JSON.stringify(key)}: ${description}`),
        ].join("\n"),
      },
    },
  };
}

export function agentModelValidationSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = schema.properties as Record<string, unknown> | undefined;
  if (properties?.model === undefined) return schema;
  return {
    ...schema,
    properties: {
      ...properties,
      model: { type: "string" },
      ...(properties.reasoning !== undefined && { reasoning: { type: "string" } }),
    },
  };
}
