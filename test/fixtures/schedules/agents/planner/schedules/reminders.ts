import { defineDynamicSchedules, schedules } from "@nautilusengineering/teve/experimental/schedules";
import { z } from "zod";
import chat from "../channels/chat.js";

// The agent's bundle and the test each load this file's values through global symbols.
const EVENTS = Symbol.for("teve.test.schedule-events");
const DENIED = Symbol.for("teve.test.schedule-denied");
const RESULTS = Symbol.for("teve.test.schedule-results");
const globals = globalThis as typeof globalThis & { [EVENTS]?: unknown[]; [DENIED]?: Set<string>; [RESULTS]?: unknown[] };
const events = (globals[EVENTS] ??= []);
const denied = (globals[DENIED] ??= new Set());
const results = (globals[RESULTS] ??= []);

const reminders = defineDynamicSchedules({
  description: "Reminders that the agent posts to the thread where a person asked for them.",
  inputSchema: z
    .object({ task: z.string().min(1), inThread: z.boolean().optional(), structured: z.boolean().optional() })
    .strict(),
  preparePayload(input, context) {
    const threadId = context.channel.continuationToken;
    if (threadId === undefined) throw new Error("A reminder needs a chat thread to post to.");
    return { task: input.task, threadId, inThread: input.inThread === true, structured: input.structured === true };
  },
  auth({ principal }) {
    return denied.has(principal.principalId) ? null : { attributes: { role: "member" } };
  },
  async run({ payload, to, waitUntil }) {
    if (payload.structured) {
      const delivery = await to(chat, { adapterName: "plan", threadId: payload.threadId }).send(payload.task, {
        title: "Count for the weekly report",
        history: [
          { role: "user", text: "We count the reminders every Monday." },
          { role: "assistant", text: "Understood." },
        ],
        outputSchema: {
          type: "object",
          properties: { count: { type: "number" } },
          required: ["count"],
          additionalProperties: false,
        },
      });
      waitUntil(delivery.result().then((result) => void results.push(result)));
      return;
    }
    const task =
      payload.task === "Count my reminders."
        ? `You have ${(await (await schedules(reminders)).list()).data.length} reminders.`
        : payload.task;
    await to(chat, { adapterName: "plan", threadId: payload.threadId }).send(
      task,
      payload.inThread ? { session: "thread" } : undefined
    );
  },
  events: {
    "occurrence.dispatched": (event) => void events.push(event),
    "occurrence.failed": (event) => void events.push(event),
  },
});

export default reminders;
