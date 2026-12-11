import { readFileTool } from "../sandbox/builtin-tools.js";

export type { ReadFileToolInput, ReadFileToolOutput } from "../vendor/eve/tools/provided/read-file.js";

export const readFile = readFileTool;

export default readFile;
