import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
/*!
 * Ported from pi's `edit` tool (packages/coding-agent/src/core/tools/edit.ts and
 * edit-diff.ts in badlogic/pi-mono v1.5.0) under the MIT License.
 */
/**
 * One targeted replacement in an `edit_file` call: exact text in the original file and its
 * replacement.
 */
export interface EditFileToolEdit {
    newText: string;
    oldText: string;
}
/** Input to the provided `edit_file` tool: the file to edit and the replacements to apply. */
export interface EditFileToolInput {
    edits: EditFileToolEdit[];
    path: string;
}
/** Result of the provided `edit_file` tool: the edited path and how many replacements were made. */
export interface EditFileToolOutput {
    /** The path as the model gave it. */
    path: string;
    replacements: number;
}
/**
 * Framework-owned executor that edits files in the default sandbox.
 */
export declare const editFile: ToolDefinition<EditFileToolInput, EditFileToolOutput>;
export default editFile;
