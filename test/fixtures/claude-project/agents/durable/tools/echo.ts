import { defineTool, defineDynamic } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineDynamic((ctx) => {
  const count = (globalThis as { claudeDurableCount?: number }).claudeDurableCount =
    ((globalThis as { claudeDurableCount?: number }).claudeDurableCount ?? 0) + 1;
  return defineTool({
    description: `Echo a value from ${ctx.turn.id}.`,
    inputSchema: z.object({ [count === 1 ? "text" : "changed"]: z.string() }),
    execute: (input) => input,
  });
});
