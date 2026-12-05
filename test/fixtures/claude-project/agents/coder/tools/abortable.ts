import { writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Wait until the turn is cancelled.",
  inputSchema: z.object({ marker: z.string() }),
  async execute({ marker }, { abortSignal }) {
    writeFileSync(marker, "started");
    try {
      await setTimeout(30_000, undefined, { signal: abortSignal });
    } finally {
      if (abortSignal.aborted) writeFileSync(marker, "aborted");
    }
  },
});
