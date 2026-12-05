import { ConnectionAuthorizationRequiredError } from "@nautilusengineering/teve/connections";
import { defineTool, toolOutput, toolOutputPart } from "@nautilusengineering/teve/tools";
import { z } from "zod";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=";

export default defineTool({
  description: "Demonstrate a projected tool result.",
  inputSchema: z.object({ error: z.boolean(), mode: z.enum(["media", "auth"]).optional() }),
  async execute({ error, mode }, ctx) {
    if (mode === "auth") {
      await ctx.getToken({
        principalType: "user",
        async getToken() { throw new ConnectionAuthorizationRequiredError("projected"); },
        async startAuthorization() { throw new Error("Claude Code must refuse before starting authorization."); },
        async completeAuthorization() { throw new Error("Claude Code has no outstanding authorization."); },
      });
    }
    if (mode === "media") return { raw: png, error, callId: ctx.callId, mode };
    return { raw: "client-only", error, callId: ctx.callId };
  },
  async toModelOutput({ error, callId, raw, mode }, ctx) {
    if (ctx.callId !== callId || ctx.toolName !== "projected" || await ctx.getSandbox() !== undefined) {
      throw new Error("Unexpected projection context.");
    }
    if (mode === "media") return toolOutput.content([toolOutputPart.file(raw, { mediaType: "image/png" })]);
    return error ? toolOutput.errorText("This is a model error.") : toolOutput.text("This is projected text.");
  },
});
