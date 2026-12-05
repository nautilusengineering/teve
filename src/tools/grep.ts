import { adapt } from "../sandbox/builtin-tools.js";
import { grep as eveTool } from "../vendor/eve/tools/provided/grep.js";

/** Searches sandbox files for matching content. */
export const grep = Object.assign(adapt(eveTool), { readOnly: true });

export default grep;
