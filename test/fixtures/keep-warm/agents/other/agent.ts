import { defineAgent } from "teve";

export default defineAgent({ model: "mock", modelOptions: { promptCacheKeepWarm: { interval: "2 seconds" } } });
