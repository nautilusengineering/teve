import { TASK_ID_INPUT_DESCRIPTION } from "./render.js";
export const agentTaskSchema = {
    type: "object",
    properties: {
        message: { type: "string", description: "Give the agent everything it needs to do the work." },
        taskId: { type: "string", description: TASK_ID_INPUT_DESCRIPTION },
    },
    required: ["message"],
    additionalProperties: false,
};
export const AGENT_MODELS = Symbol.for("teve.agent-models");
export const agentModels = (tool) => tool[AGENT_MODELS];
export function agentModelSchema(models) {
    return {
        ...agentTaskSchema,
        properties: {
            ...agentTaskSchema.properties,
            model: {
                type: "string",
                enum: models.map(({ key }) => key),
                description: [
                    "Omit model to use your current model. When continuing a task, omit model or repeat the original key.",
                    ...models.map(({ key, description }) => `${JSON.stringify(key)}: ${description}`),
                ].join("\n"),
            },
        },
    };
}
