import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Build a project.",
  inputSchema: { type: "object", properties: { project: { type: "string" } }, required: ["project"] },
  label: { start: ({ project }: { project: string }) => `Building ${project}` },
  execute: ({ project }: { project: string }) => ({ project }),
});
