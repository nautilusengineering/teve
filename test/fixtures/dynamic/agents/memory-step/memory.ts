import { defineMemory, defineTool } from "@nautilusengineering/teve";

export default defineMemory({
  scope: "notes",
  provider: {
    recall: { "turn.started": () => ({ messages: [{ content: "Safely recalled note." }] }) },
    tools: () => ({
      lookup: defineTool({
        description: "A memory lookup.", inputSchema: { type: "object" }, execute: () => "note",
      }),
    }),
  },
});
