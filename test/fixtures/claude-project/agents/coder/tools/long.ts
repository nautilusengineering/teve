import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Return a text of a given length.",
  inputSchema: z.object({ chars: z.number() }),
  execute: (input) =>
    input.chars >= 8 ? `HEAD${"x".repeat(input.chars - 8)}TAIL` : "x".repeat(Math.max(0, input.chars)),
});
