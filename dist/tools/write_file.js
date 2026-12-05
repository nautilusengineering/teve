import { sandboxTool } from "../sandbox/builtin-tools.js";
import { writeFile as eveTool } from "../vendor/eve/tools/provided/write-file.js";
export const writeFile = sandboxTool(eveTool);
export default writeFile;
