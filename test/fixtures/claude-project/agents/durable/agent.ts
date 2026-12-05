import { defineAgent, defineDynamic } from "@nautilusengineering/teve";

export default defineAgent({
  harness: "claude-code",
  dynamicDefinitions: "turn",
  model: defineDynamic((ctx) => ctx.session.name === "unsupported-selection"
    ? { model: "claude-test-5.5", reasoning: "low" }
    : { model: "claude-test-5.5" }),
});
