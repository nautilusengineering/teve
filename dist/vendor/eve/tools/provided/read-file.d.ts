import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
/** Input to the provided `read_file` tool: the file to read and an optional line range. */
export interface ReadFileToolInput {
    filePath: string;
    limit?: number;
    offset?: number;
}
/**
 * Result of the provided `read_file` tool: the file's content with paging details, or file
 * metadata for an image or PDF the model reads natively.
 */
export interface ReadFileToolOutput {
    content: string;
    /** Set when the file is a PNG, JPEG, GIF, or WebP image or a PDF that the model reads natively. */
    file?: {
        height?: number;
        mediaType: string;
        pages?: number;
        size: number;
        width?: number;
    };
    nextOffset?: number;
    path: string;
    totalLines: number;
    truncated: boolean;
}
/**
 * Input schema for the provided `read_file` tool.
 */
export declare const READ_FILE_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<ReadFileToolInput>;
/**
 * Output schema for the provided `read_file` tool.
 */
export declare const READ_FILE_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<ReadFileToolOutput>;
/**
 * Framework-owned executor that delegates to the default sandbox.
 */
export declare const readFile: ToolDefinition<ReadFileToolInput, ReadFileToolOutput>;
export default readFile;
