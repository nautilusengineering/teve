import { defineAgent } from "teve";

export default defineAgent({ model: "mock", modelOptions: { providerOptions: { anthropic: { effort: "low" } } } });
