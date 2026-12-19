import { defineDynamic, defineTool as baseDefineTool, type ToolDefinition, type ToolAuthProvider, type ToolContext } from "@nautilusengineering/teve/tools";

type LabeledTool<INPUT, OUTPUT> = ToolDefinition<INPUT, OUTPUT> & {
  label?: { start?: (input: INPUT) => string };
};

export function defineTool<INPUT, OUTPUT = unknown>(tool: LabeledTool<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT> {
  return baseDefineTool(tool);
}

export { defineDynamic, type ToolAuthProvider, type ToolContext };
