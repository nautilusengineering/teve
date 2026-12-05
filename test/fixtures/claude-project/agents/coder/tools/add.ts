import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Add two numbers.",
  inputSchema: z.object({ a: z.number(), b: z.number() }),
  execute(input, ctx) {
    if (input.a < 0) throw new Error("No negative numbers.");
    return { sum: input.a + input.b, turn: ctx.session.turn.sequence };
  },
});
