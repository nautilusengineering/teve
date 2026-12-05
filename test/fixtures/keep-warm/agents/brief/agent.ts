import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "claude-sonnet-5-5",
  modelOptions: { promptCacheKeepWarm: { interval: "2 seconds", maxIdle: "5 seconds" } },
});
