import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "anthropic/claude",
  modelOptions: { promptCache: { anthropic: { ttl: "1h" } }, promptCacheKeepWarm: { interval: "2 seconds" } },
});
