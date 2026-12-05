import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "anthropic/claude", modelOptions: { promptCache: { anthropic: { ttl: "1h" } } } });
