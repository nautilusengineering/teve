import { defineDynamic, defineTool } from "@nautilusengineering/teve/tools";

export default defineDynamic(({ stepNumber }) => {
  const first = stepNumber === 0;
  return {
    [first ? "first" : "second"]: defineTool({
      description: first ? "The first phase." : "The second phase.",
      inputSchema: { type: "object", properties: {} },
      execute: () => ({ phase: first ? 0 : 1 }),
    }),
  };
});
