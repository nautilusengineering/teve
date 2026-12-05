export { refreshReadFileStamp } from "../../execution/sandbox/write-file.js";
import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
/** Input to the provided `write_file` tool: the file path and its full new content. */
export interface WriteFileToolInput {
    content: string;
    filePath: string;
}
/**
 * Result of the provided `write_file` tool: the written path and whether the file already existed.
 */
export interface WriteFileToolOutput {
    existed: boolean;
    path: string;
}
/**
 * Input schema for the provided `write_file` tool.
 */
export declare const WRITE_FILE_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<WriteFileToolInput>;
/**
 * Output schema for the provided `write_file` tool.
 */
export declare const WRITE_FILE_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<WriteFileToolOutput>;
/**
 * Framework-owned executor that delegates to the default sandbox.
 */
export declare const writeFile: ToolDefinition<WriteFileToolInput, WriteFileToolOutput>;
export default writeFile;
