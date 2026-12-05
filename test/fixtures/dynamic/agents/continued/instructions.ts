import { defineDynamic, defineInstructions } from "@nautilusengineering/teve";

export default defineDynamic(async (ctx) => {
  const memo = await ctx.memo(ctx.session.id, () => {
    const state = globalThis as { continuedMemo?: number };
    return state.continuedMemo = (state.continuedMemo ?? 0) + 1;
  });
  return defineInstructions({ content: `Session memo: ${memo}` });
});
