import { defineSchedule } from "@nautilusengineering/teve/schedules";
import chat from "../../channels/chat.js";

export default defineSchedule({
  cron: "30 9 * * 1-5",
  async run({ to, appAuth }) {
    await to(chat, { adapterName: "plan", threadId: "plan:t-fixed" }).send("Standup time.", { auth: appAuth });
  },
});
