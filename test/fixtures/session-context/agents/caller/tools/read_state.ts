import { defineTool } from "@nautilusengineering/teve";
import { defineState } from "@nautilusengineering/teve/context";

const greeting = defineState("test.greeting", () => "hello");

export default defineTool({
  description: "Read the default greeting.",
  inputSchema: { type: "object", additionalProperties: false },
  execute: () => greeting.get(),
});
