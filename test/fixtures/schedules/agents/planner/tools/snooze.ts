import { defineTool } from "@nautilusengineering/teve";
import { schedules } from "@nautilusengineering/teve/experimental/schedules";
import reminders from "../schedules/reminders.js";

export default defineTool({
  description: "Remind the person of a task in one hour.",
  inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
  async execute(input: { task: string }) {
    const client = await schedules(reminders);
    return await client.create({ name: "snooze", expression: { type: "delay", minutes: 60 }, payload: { task: input.task } });
  },
});
