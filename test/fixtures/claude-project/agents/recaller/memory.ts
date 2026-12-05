import { appendFileSync } from "node:fs";
import { defineMemory, defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineMemory({
  scope: ({ agent }) => agent,
  provider: {
    recall: { "turn.started": () => ({ messages: [{ id: "note", content: "REMEMBER: the gate code is 2290" }] }) },
    capture: {
      "turn.completed"(ctx) {
        const file = process.env.TEVE_TEST_CLAUDE_MEMORY_LOG;
        if (file) appendFileSync(file, `${JSON.stringify(ctx.messages)}\n`);
      },
    },
    tools: () => ({
      lookup: defineTool({
        description: "Look up a note.",
        inputSchema: z.object({ q: z.string() }),
        execute: ({ q }) => `note for ${q}`,
      }),
    }),
  },
});
