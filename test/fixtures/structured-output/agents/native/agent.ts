import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "mock",
  structuredOutput: "provider",
  modelOptions: { providerOptions: { anthropic: { effort: "low" } } },
});
