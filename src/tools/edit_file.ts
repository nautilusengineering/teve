import { sandboxTool } from "../sandbox/builtin-tools.js";
import { editFile as eveTool } from "../vendor/eve/tools/provided/edit-file.js";

export type { EditFileToolEdit, EditFileToolInput, EditFileToolOutput } from "../vendor/eve/tools/provided/edit-file.js";

export const editFile = sandboxTool(eveTool);

export default editFile;
