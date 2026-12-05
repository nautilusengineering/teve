import { defineAgent } from "teve";

export default defineAgent({ model: "budget", dynamicDefinitions: "turn", maxSteps: 15, compaction: false });
