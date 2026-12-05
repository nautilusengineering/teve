import { defineTool } from "teve";

export default defineTool({
  description: "Echo a value.",
  inputSchema: { type: "object" },
  execute: (input) => input,
});
