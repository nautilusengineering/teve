import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "continue-model",
  dynamicDefinitions: "step",
  compaction: false,
  stopWhen: ({ steps }) => steps.at(-1)?.toolResults.some(({ name }) => name === "second") ?? false,
});
