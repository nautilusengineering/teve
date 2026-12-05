import { defineDynamicSchedules } from "@nautilusengineering/teve/experimental/schedules";
import { inMemoryScheduleProvider } from "@nautilusengineering/teve/experimental/schedules/testing";
import { z } from "zod";

export default defineDynamicSchedules({
  description: "Digests of the week's work.",
  tool: "deferred",
  inputSchema: z.object({ topic: z.string() }).strict(),
  provider: inMemoryScheduleProvider(),
  auth: () => ({ attributes: {} }),
  run() {},
});
