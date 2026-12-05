import { defineDynamic, defineInstructions } from "teve";

export default defineDynamic(async (ctx) => {
  const memo = await ctx.memo("key", () => "old");
  return defineInstructions({ content: `Memo: ${memo}` });
});
