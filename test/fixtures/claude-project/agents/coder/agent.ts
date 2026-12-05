import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "anthropic/claude-test-5.5", harness: "claude-code", maxSteps: 7 });
