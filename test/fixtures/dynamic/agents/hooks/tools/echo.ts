import { defineTool } from "teve";

export default defineTool({
  description: "Save the supplied value.",
  inputSchema: { type: "object", properties: {} },
  execute: () => "saved",
});
