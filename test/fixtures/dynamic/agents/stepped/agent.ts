import { defineAgent, defineDynamic } from "@nautilusengineering/teve";

export default defineAgent({
  dynamicDefinitions: "step",
  model: defineDynamic(async (ctx) => {
    const messages = JSON.stringify(await ctx.messages());
    return messages.includes("steer-to-vip") && messages.includes("first result")
      ? { model: "step-script-vip", maxOutputTokens: 53 }
      : { model: "step-script", reasoning: "low" };
  }),
});
