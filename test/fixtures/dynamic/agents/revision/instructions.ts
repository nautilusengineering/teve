import { defineDynamic, defineInstructions } from "@nautilusengineering/teve";

export default defineDynamic(async (ctx) => {
  const memo = await ctx.memo("key", () => "old");
  return defineInstructions({ content: `Memo: ${memo}` });
});
