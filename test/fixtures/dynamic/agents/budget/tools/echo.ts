import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Save the supplied value.",
  inputSchema: { type: "object", properties: {} },
  execute: () => "saved",
});
