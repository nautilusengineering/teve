import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Ask the person one question.",
  inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  endsTurn: true,
  execute: ({ question }: { question: string }) => {
    if (question === "") throw new Error("Write the question.");
    return { asked: question };
  },
});
