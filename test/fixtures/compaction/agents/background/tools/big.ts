import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Return a text of the given size.",
  inputSchema: z.object({ size: z.number() }),
  execute: ({ size }) => "y".repeat(size),
});
