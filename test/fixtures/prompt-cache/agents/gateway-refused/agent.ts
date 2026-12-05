import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "openai/gpt", modelOptions: { promptCache: { anthropic: {} } } });
