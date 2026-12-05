import { defineTool } from "teve";

export default defineTool({
  description: "A tool filtered out by prepareStep.",
  inputSchema: { type: "object", properties: {} },
  execute: () => "unused",
});
