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
