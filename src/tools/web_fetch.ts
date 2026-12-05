import { adapt } from "../sandbox/builtin-tools.js";
import { webFetch as eveTool } from "../vendor/eve/tools/provided/web-fetch.js";

/** Fetches an HTTPS URL from the worker and returns its content as Markdown, text, or HTML. */
export const webFetch = Object.assign(adapt(eveTool), { readOnly: true });

export default webFetch;
