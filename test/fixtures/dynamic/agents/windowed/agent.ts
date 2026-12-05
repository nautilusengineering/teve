import { defineAgent, defineDynamic } from "@nautilusengineering/teve";

export default defineAgent({
  dynamicDefinitions: "step",
  model: defineDynamic(() => ({
    model: "mock",
    modelContextWindowTokens: 4_000,
    maxOutputTokens: 31,
    modelOptions: { providerOptions: { mock: { selected: true } } },
  })),
  modelOptions: { providerOptions: { mock: { base: true } } },
  compaction: { threshold: 0.5, contextWindow: 90_000, model: "mock-vip" },
});
