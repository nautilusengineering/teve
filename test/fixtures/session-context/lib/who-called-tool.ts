import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Say who sent the message of this turn.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  execute: (_input, ctx) => ({ sessionId: ctx.sessionId, session: ctx.session }),
});
