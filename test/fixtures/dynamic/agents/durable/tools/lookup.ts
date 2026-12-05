import { defineDynamic, defineTool, toolOutput } from "@nautilusengineering/teve/tools";
import { z } from "zod";

export default defineDynamic(async (ctx) => {
  const state = globalThis as { durableLookup?: string; durableMemoKey?: string; durableSchema?: boolean };
  const value = await ctx.memo(state.durableMemoKey ?? "lookup", () => state.durableLookup ?? "original");
  return defineTool({
    description: "Read a saved value.",
    inputSchema: state.durableSchema ? z.object({ changed: z.string() }) : z.object({}),
    execute: () => value,
    toModelOutput: (value) => toolOutput.text(value),
  });
});
