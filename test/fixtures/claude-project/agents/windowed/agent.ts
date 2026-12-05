import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "anthropic/claude-test-5.5",
  harness: "claude-code",
  compaction: { threshold: 0.4, contextWindow: 200_000 },
});
