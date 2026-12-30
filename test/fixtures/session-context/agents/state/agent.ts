import { defineAgent, defineDynamic } from "@nautilusengineering/teve";
import { configured, prepared } from "./state.js";

export default defineAgent({
  dynamicDefinitions: "turn",
  model: defineDynamic(() => {
    configured.update((value) => value + 1);
    return "mock";
  }),
  prepareStep() {
    prepared.update((value) => value + 1);
  },
});
