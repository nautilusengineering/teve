import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "mock",
  compaction: { contextWindow: 8_000, threshold: 0.45, backgroundThreshold: 0.36 },
});
