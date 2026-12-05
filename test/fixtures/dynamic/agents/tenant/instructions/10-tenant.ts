import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";

export default defineDynamic(async (ctx) => {
  if (ctx.session.name === "quiet") return null;
  const messages = await ctx.messages();
  return defineInstructions({
    content: `Tenant: ${ctx.session.name}. Model: ${ctx.model.id}. Messages: ${messages.length}. Sender: ${ctx.session.auth.current?.principalId ?? "nobody"}.`,
  });
});
