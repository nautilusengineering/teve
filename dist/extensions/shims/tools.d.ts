import { defineDynamic, type ToolDefinition, type ToolAuthProvider, type ToolContext } from "@nautilusengineering/teve/tools";
type LabeledTool<INPUT, OUTPUT> = ToolDefinition<INPUT, OUTPUT> & {
    label?: {
        start?: (input: INPUT) => string;
    };
};
export declare function defineTool<INPUT, OUTPUT = unknown>(tool: LabeledTool<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT>;
export { defineDynamic, type ToolAuthProvider, type ToolContext };
