import { Context } from "@temporalio/activity";
import { defineTool } from "../define.js";
import { markTaskRead } from "../execution/tasks/tools.js";
import { taskOwner } from "../execution/tasks/table.js";
import { readTaskSnapshot } from "../subagents/read.js";
/** Reads recent events of a managed task in the current session. */
export const readTask = markTaskRead(defineTool({
    description: "Read recent events and the current status of a task in this session. Pass the returned next value as cursor to read more of a long reply.",
    readOnly: true,
    inputSchema: {
        type: "object",
        properties: {
            taskId: { type: "string" },
            cursor: {
                type: "object",
                properties: { eventIndex: { type: "integer", minimum: 0 }, textOffset: { type: "integer", minimum: 1 } },
                required: ["eventIndex", "textOffset"],
                additionalProperties: false,
            },
        },
        required: ["taskId"],
        additionalProperties: false,
    },
    availableInSubagents: false,
    execute(input, ctx) {
        if (typeof input?.taskId !== "string" || input.taskId === "")
            throw new Error("A task read needs a taskId.");
        return readTaskSnapshot(Context.current().client, ctx.session.id, {
            taskId: input.taskId,
            ...(input.cursor !== undefined && { cursor: input.cursor }),
            owner: taskOwner(ctx.session.auth.current),
            initiator: taskOwner(ctx.session.auth.initiator),
        });
    },
}));
export default readTask;
