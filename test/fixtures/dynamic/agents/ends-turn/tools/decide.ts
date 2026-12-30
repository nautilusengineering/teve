import { defineTool } from "@nautilusengineering/teve";

const record = (value: string) => (globalThis as { decisionLog?: string[] }).decisionLog?.push(value);

export function shouldStop(output: { choice: string }) {
  record(output.choice);
  if (output.choice === "reject") throw new Error("Decision failed.");
  return output.choice === "stop";
}

export default defineTool({
  description: "Decide whether to continue.",
  inputSchema: { type: "object", properties: { choice: { type: "string" } }, required: ["choice"] },
  retries: 1,
  execute({ choice }: { choice: string }) {
    record("execute");
    if (choice === "fail") throw new Error("Execution failed.");
    return { choice, endsTurn: true };
  },
  endsTurn: async (output) => shouldStop(output),
  toModelOutput: () => ({ type: "text", value: "projected" }),
});
