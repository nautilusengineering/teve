import { defineDynamic, defineInstructions } from "@nautilusengineering/teve";

export default defineDynamic(async (ctx) => {
  let late = "";
  if (ctx.session.name === "frozen") {
    if (ctx.stepNumber === 1) {
      const state = globalThis as { releaseFrozenStep?: () => void };
      await new Promise<void>((resolve) => { state.releaseFrozenStep = resolve; });
    }
    late = `, late steer ${JSON.stringify(await ctx.messages()).includes("later steering")}`;
  }
  return defineInstructions({
    content: `step ${ctx.stepNumber}, ${ctx.session.auth.initiator?.principalId}, ${ctx.session.auth.current?.principalId}${late}`,
  });
});
