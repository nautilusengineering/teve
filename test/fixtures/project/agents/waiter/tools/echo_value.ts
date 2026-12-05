import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Echo a value.",
  inputSchema: { type: "object" },
  execute: (input) => input,
});
