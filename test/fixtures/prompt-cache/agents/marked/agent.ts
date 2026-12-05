import { defineAgent } from "teve";

export default defineAgent({ model: "mock", modelOptions: { promptCache: { anthropic: {} } } });
