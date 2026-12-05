import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "mock",
  compaction: { contextWindow: 1_000, threshold: 0.5 },
  modelOptions: { providerOptions: { anthropic: { effort: "low" } } },
});
