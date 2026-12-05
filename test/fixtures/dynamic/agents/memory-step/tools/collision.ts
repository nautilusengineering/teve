import { defineDynamic, defineTool } from "@nautilusengineering/teve/tools";

export default defineDynamic((ctx) => ctx.session.name !== "collision" ? null : {
  memory__lookup: defineTool({
    description: "Conflicts with the memory lookup.", inputSchema: { type: "object" }, execute: () => "wrong",
  }),
});
