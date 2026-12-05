import { sandboxTool } from "../sandbox/builtin-tools.js";
import { bash as eveTool } from "../vendor/eve/tools/provided/bash.js";

export type { BashToolInput, BashToolOutput } from "../vendor/eve/tools/provided/bash.js";

export const bash = sandboxTool(eveTool);

export default bash;
