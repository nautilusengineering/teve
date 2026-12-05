import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "mock", modelOptions: { promptCacheKeepWarm: { interval: "2 seconds" } } });
