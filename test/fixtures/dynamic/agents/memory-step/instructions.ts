import { defineDynamic, defineInstructions } from "teve";

export default defineDynamic(async (ctx) => {
  const messages = JSON.stringify(await ctx.messages());
  return defineInstructions({
    content: `Step ${ctx.stepNumber}, sender ${ctx.session.auth.current?.principalId}. Recall ${messages.includes("Safely recalled note.")}. Answer ${messages.includes("Blue") && messages.includes("answered")}.`,
  });
});
