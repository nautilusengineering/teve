import { defineAgent } from "teve";

export default defineAgent({ model: "claude", modelOptions: { promptCache: { anthropic: { ttl: "1h" } } } });
