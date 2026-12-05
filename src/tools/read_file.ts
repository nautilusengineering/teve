import { sandboxTool } from "../sandbox/builtin-tools.js";
import { readFile as eveTool } from "../vendor/eve/tools/provided/read-file.js";

export type { ReadFileToolInput, ReadFileToolOutput } from "../vendor/eve/tools/provided/read-file.js";

import { toolOutput } from "../vendor/eve/tools/model-output.js";
import { toolMediaEnabled } from "./read-file-media.js";

export const readFile = Object.assign(
  sandboxTool({
    ...eveTool,
    description: eveTool.description.replace("are shown to you as files", "are shown to you as files when tool artifact storage is enabled"),
    toModelOutput: (output) => output.file && !toolMediaEnabled()
      ? toolOutput.text(output.content)
      : eveTool.toModelOutput!(output),
  }),
  { readOnly: true }
);

export default readFile;
