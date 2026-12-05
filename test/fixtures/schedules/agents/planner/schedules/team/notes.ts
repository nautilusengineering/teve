import { byPrincipal, defineDynamicSchedules } from "@nautilusengineering/teve/experimental/schedules";
import { inMemoryScheduleProvider } from "@nautilusengineering/teve/experimental/schedules/testing";
import { z } from "zod";
import chat from "../../channels/chat.js";

export default defineDynamicSchedules({
  inputSchema: z.object({ note: z.string(), threadId: z.string() }).strict(),
  provider: inMemoryScheduleProvider(),
  scopes: {
    personal: byPrincipal,
    shared: { description: "Notes that everyone can manage.", resolve: () => "everyone" },
  },
  auth: () => ({ attributes: {} }),
  async run({ payload, to }) {
    await to(chat, { adapterName: "plan", threadId: payload.threadId }).send(payload.note);
  },
});
