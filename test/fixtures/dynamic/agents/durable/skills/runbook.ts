import { defineDynamic, defineSkill } from "teve/skills";

export default defineDynamic((ctx) => ctx.session.name !== "cold" ? null : defineSkill({
  description: "A runbook to load.",
  content: (globalThis as { durableSkill?: string }).durableSkill ?? "Original runbook.",
}));
