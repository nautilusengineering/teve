import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "mock", compaction: { contextWindow: 4_000, threshold: 0.5 } });
