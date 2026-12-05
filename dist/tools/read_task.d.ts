import { type TaskReadCursor } from "../subagents/read.js";
/** Reads recent events of a managed task in the current session. */
export declare const readTask: import("../define.js").ToolDefinition<{
    taskId: string;
    cursor?: TaskReadCursor;
}, unknown>;
export default readTask;
