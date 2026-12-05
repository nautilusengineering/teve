import { defineAgent, defineDynamic } from "@nautilusengineering/teve";

export default defineAgent({
  dynamicDefinitions: "turn",
  model: defineDynamic((ctx) => ctx.session.name === "invalid"
    ? { model: "mock", maxOutputTokens: 0 }
    : { model: "mock-vip", modelContextWindowTokens: 50_000, maxOutputTokens: 45, reasoning: "low", modelOptions: { providerOptions: { mock: { selected: true } } } }),
  modelOptions: { providerOptions: { mock: { base: true, selected: false } } },
});
