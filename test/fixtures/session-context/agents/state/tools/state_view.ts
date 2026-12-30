import { defineTool } from "@nautilusengineering/teve";
import { configured, delivered, opened, prepared, settled } from "../state.js";

export default defineTool({
  description: "Inspect state from session callbacks.",
  inputSchema: { type: "object", additionalProperties: false },
  execute: () => ({
    configured: configured.get(),
    delivered: delivered.get(),
    opened: opened.get(),
    prepared: prepared.get(),
    settled: settled.get(),
  }),
});
