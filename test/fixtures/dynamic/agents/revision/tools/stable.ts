import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Return a result.",
  inputSchema: { type: "object", properties: {} },
  execute: () => "stable result",
});
