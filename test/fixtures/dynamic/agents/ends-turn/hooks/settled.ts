import { calls, reply } from "@nautilusengineering/teve/events";
import { defineHook } from "@nautilusengineering/teve/hooks";

export default defineHook({
  events: {
    "turn.settled": (event, ctx) => {
      const log = ((globalThis as { endsTurnSettled?: Record<string, unknown[]> }).endsTurnSettled ??= {});
      (log[ctx.session.id] ??= []).push({
        outcome: event.data.outcome,
        reply: reply(ctx.view, event.data.turnId).map((part) => part.value),
        tools: calls(ctx.view, { turnId: event.data.turnId }).map((call) => call.name),
      });
    },
  },
});
