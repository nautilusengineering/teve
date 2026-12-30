import { expect, test } from "vitest";
import { agent } from "../src/tools/agent.js";

test("open model selection offers optional reasoning without exposing provider-default", () => {
  for (const models of ["*", (selection: { model: string }) => selection.model] as const) {
    const tool = agent({ models });
    expect(tool.inputSchema).toMatchObject({
      additionalProperties: false,
      required: ["message"],
      properties: {
        model: { type: "string", description: expect.stringContaining("AI Gateway model ID or model name") },
        reasoning: { type: "string", enum: ["none", "minimal", "low", "medium", "high", "xhigh"] },
      },
    });
    expect(tool.inputSchema).not.toHaveProperty("properties.model.enum");
    expect(tool.description).toContain("A task keeps the model and reasoning effort it started with.");
  }
});
