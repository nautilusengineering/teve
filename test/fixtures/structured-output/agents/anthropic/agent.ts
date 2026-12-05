import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "claude-sonnet-5-5",
  structuredOutput: "provider",
  modelOptions: { providerOptions: { anthropic: { effort: "low" } } },
});
