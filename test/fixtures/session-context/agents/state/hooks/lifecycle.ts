import { defineHook } from "@nautilusengineering/teve/hooks";
import { opened, settled } from "../state.js";

export default defineHook({
  events: {
    "turn.started"() {
      opened.update((value) => value + 1);
      settled.get();
    },
    "call.settled"(event) {
      if (event.data.outcome === "completed") settled.update((value) => value + 1);
    },
  },
});
