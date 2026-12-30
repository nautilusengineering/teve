import { defineWorkflowTool } from "@nautilusengineering/teve";
import { count } from "../state.js";

export default defineWorkflowTool({
  description: "Run a counter in a workflow tool.",
  inputSchema: { type: "object", properties: { step: { type: "boolean" } }, required: ["step"] },
  async execute({ step }, ctx) {
    count.update((value) => value + 1);
    if (step) return await ctx.step("read-count", () => count.get());
    await ctx.sleep("1ms");
    return count.get();
  },
});
