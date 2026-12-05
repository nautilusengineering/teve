import { defineDynamic, defineInstructions } from "@nautilusengineering/teve";

export default defineDynamic(async (ctx) => {
  if (ctx.session.name === "retry-load") {
    const state = globalThis as { retryLoadAttempts?: number };
    state.retryLoadAttempts = (state.retryLoadAttempts ?? 0) + 1;
    if (state.retryLoadAttempts === 1) throw new Error("The settings request timed out.");
  }
  const saved = await ctx.memo({ a: 1, b: 2 }, ({ idempotencyKey }) => {
    if (!idempotencyKey) throw new Error("Missing memo idempotency key.");
    return (globalThis as { durableMemoCount?: number }).durableMemoCount =
      ((globalThis as { durableMemoCount?: number }).durableMemoCount ?? 0) + 1;
  });
  const { initiator, current } = ctx.session.auth;
  const messages = await ctx.messages();
  return defineInstructions({
    content: [
      initiator?.principalId, current?.principalId, ctx.channel?.kind, ctx.turn.status,
      ctx.stepNumber, ctx.model.id, messages.length, saved,
    ].join(" "),
  });
});
