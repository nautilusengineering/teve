import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "claude-sonnet-5-5",
  harness: "claude-code",
  modelOptions: { promptCacheKeepWarm: true },
});
