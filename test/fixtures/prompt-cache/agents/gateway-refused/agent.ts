import { defineAgent } from "teve";

export default defineAgent({ model: "openai/gpt", modelOptions: { promptCache: { anthropic: {} } } });
