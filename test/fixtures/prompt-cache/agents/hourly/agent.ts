import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "claude", modelOptions: { promptCache: { anthropic: { ttl: "1h" } } } });
