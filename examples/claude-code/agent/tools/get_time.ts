import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Get the current date and time in a time zone.",
  inputSchema: z.object({ zone: z.string().min(1).describe("An IANA time zone, such as Europe/Paris") }),
  execute(input) {
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: input.zone, dateStyle: "full", timeStyle: "long" });
    return { zone: input.zone, time: time.format(new Date()) };
  },
});
