import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "mock",
  compaction: {
    contextWindow: 4_000,
    threshold: 0.75,
    afterTurnThreshold: 0.45,
    maxOutputTokens: 2_048,
    reasoning: "none",
  },
});
