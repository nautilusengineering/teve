import { defineDynamic, defineSkill } from "@nautilusengineering/teve/skills";

const runs = ((globalThis as { dynamicRuns?: Record<string, number> }).dynamicRuns ??= {});
const count = (name: string) => {
  runs[name] = (runs[name] ?? 0) + 1;
};

export default defineDynamic(async (ctx) => {
  const plan = await ctx.memo(["plan", ctx.session.id], () => {
    count(`session:${ctx.session.name}`);
    return { tier: ctx.session.name.startsWith("vip") ? "gold" : "standard" };
  });
  await ctx.memo(["turn", ctx.turn.id], () => {
    count(`turn:${ctx.session.name}`);
    return null;
  });
  return defineSkill({
    description: `Use for the ${plan.tier} playbook of ${ctx.session.name}.`,
    content: `The ${plan.tier} playbook of ${ctx.session.name}.`,
  });
});
