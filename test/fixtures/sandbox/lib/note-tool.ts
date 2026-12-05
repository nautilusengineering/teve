import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Write a note in the sandbox, or read the note.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  async execute(input: { text?: string }, ctx) {
    const sandbox = await ctx.getSandbox();
    if (input.text !== undefined) await sandbox.writeTextFile({ path: "note.txt", content: input.text });
    return { note: await sandbox.readTextFile({ path: "note.txt" }) };
  },
});
