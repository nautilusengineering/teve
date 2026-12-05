import { workflowTool } from "../sandbox/builtin-tools.js";
import { sleep as eveTool } from "../vendor/eve/tools/provided/sleep.js";

/** Waits on a durable timer. An incoming steering message can end the wait early. */
export const sleep = workflowTool("sleep", eveTool);

export default sleep;
