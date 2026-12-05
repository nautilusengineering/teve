import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Stop the sandbox.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_input, ctx) {
    const sandbox = await ctx.getSandbox();
    await sandbox.stop();
    return { stopped: true };
  },
});
