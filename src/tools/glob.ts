import { adapt } from "../sandbox/builtin-tools.js";
import { glob as eveTool } from "../vendor/eve/tools/provided/glob.js";

/** Finds sandbox files matching a glob pattern. */
export const glob = Object.assign(adapt(eveTool), { readOnly: true });

export default glob;
