import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Get the time in a time zone.",
  inputSchema: {
    type: "object",
    properties: { zone: { type: "string" } },
    required: ["zone"],
  },
  execute: (input: { zone: string }) => ({ zone: input.zone, time: "12:00" }),
});
