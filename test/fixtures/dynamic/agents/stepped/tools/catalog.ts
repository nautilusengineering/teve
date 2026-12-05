import { defineDynamic, defineTool } from "@nautilusengineering/teve/tools";
import { z } from "zod";

export default defineDynamic((ctx) => {
  const first = ctx.stepNumber === 0;
  return {
    change: defineTool({
      description: first ? "First declaration." : "Second declaration.",
      inputSchema: z.object({ [first ? "one" : "two"]: z.string() }),
      execute: (input) => ({ input, value: first ? "first result" : "second result" }),
    }),
    [first ? "withdrawn" : "introduced"]: defineTool({
      description: first ? "Withdraw after the first step." : "Introduced after the first step.",
      inputSchema: z.object({}),
      execute: () => (first ? "old tool" : "new tool"),
    }),
  };
});
