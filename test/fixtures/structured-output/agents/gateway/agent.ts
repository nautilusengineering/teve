import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "anthropic/claude",
  modelOptions: { providerOptions: { anthropic: { effort: "low" }, gateway: { order: ["anthropic"] } } },
});
