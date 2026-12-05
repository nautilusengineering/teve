import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "mock", modelOptions: { promptCache: { anthropic: {} } } });
