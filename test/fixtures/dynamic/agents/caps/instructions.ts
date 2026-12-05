import { defineDynamic, defineInstructions } from "@nautilusengineering/teve";

export default defineDynamic(async (ctx) => {
  const messages = await ctx.messages();
  const complete = messages.some(({ content }) => typeof content === "string" && content.endsWith("end of context"));
  return defineInstructions({
    content: (complete ? "Saw complete context. " : "") + "x".repeat((ctx.session.name === "manifest" ? 1100 : 375) * 1024),
  });
});
