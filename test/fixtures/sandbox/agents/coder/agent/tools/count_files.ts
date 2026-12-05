import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Count the files in the workspace root.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_input, ctx) {
    const sandbox = await ctx.getSandbox();
    const result = await sandbox.run({ command: "ls | wc -l" });
    return { files: Number(result.stdout.trim()) };
  },
});
