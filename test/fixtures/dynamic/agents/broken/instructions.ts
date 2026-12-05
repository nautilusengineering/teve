import { defineDynamic, defineInstructions } from "teve/instructions";

export default defineDynamic((ctx) => {
  if (ctx.session.name === "unknown") throw new Error("No tenant has this name.");
  return defineInstructions({ content: `You serve ${ctx.session.name}.` });
});
