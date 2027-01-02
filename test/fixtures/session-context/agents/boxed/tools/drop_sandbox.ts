import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Delete the sandbox, so that the next call starts a new one.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_input, ctx) {
    await (await ctx.getSandbox()).delete();
    return { dropped: true };
  },
});
