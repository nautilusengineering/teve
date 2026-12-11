import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Ask the person one question.",
  inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  execute: ({ question }: { question: string }) => ({ asked: question }),
});
