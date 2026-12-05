import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Returns a fixed time.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  execute: () => "12:00",
});
