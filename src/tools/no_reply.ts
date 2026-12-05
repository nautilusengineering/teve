import { workflowTool } from "../sandbox/builtin-tools.js";
import { noReply as eveTool } from "../vendor/eve/tools/provided/no-reply.js";

/** Ends the turn without sending a reply. */
export const noReply = workflowTool("no_reply", eveTool);

export default noReply;
