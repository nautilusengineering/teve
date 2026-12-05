import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Set labels. The input is an object of label names and their values.",
  inputSchema: z.record(z.string(), z.string()),
  execute: (input) => input,
});
