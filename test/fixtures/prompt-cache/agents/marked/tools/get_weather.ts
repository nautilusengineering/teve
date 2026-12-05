import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Get the weather for a city.",
  inputSchema: z.object({ city: z.string() }),
  execute(input, ctx) {
    if (input.city === "Atlantis") throw new Error("No city named Atlantis.");
    return { city: input.city, temperatureC: 21, sessionId: ctx.sessionId };
  },
});
