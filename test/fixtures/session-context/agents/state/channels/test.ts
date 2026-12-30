import { defineChannel } from "@nautilusengineering/teve/channels";
import { delivered } from "../state.js";

export default defineChannel({
  routes: [],
  deliver(payload) {
    delivered.update((value) => value + 1);
    return payload;
  },
});
