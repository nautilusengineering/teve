import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "hooks-script",
  maxSteps: 2,
  async prepareStep(ctx) {
    if (ctx.session.name === "cancel-prep") {
      const state = globalThis as { prepState?: string };
      state.prepState = "waiting";
      await new Promise<void>((resolve) => ctx.abortSignal.addEventListener("abort", () => {
        state.prepState = "cancelled";
        resolve();
      }, { once: true }));
      return;
    }
    if (ctx.session.name === "retry-hooks" && ctx.stepNumber === 0) {
      const state = globalThis as { retryPrepareAttempts?: number };
      state.retryPrepareAttempts = (state.retryPrepareAttempts ?? 0) + 1;
      if (state.retryPrepareAttempts === 1) throw new Error("The preparation request timed out.");
    }
    if (ctx.session.name === "bad-tool") return { toolChoice: { type: "tool", toolName: "missing" } };
    if (ctx.session.name === "broken-prep") throw new Error("Preparation stopped.");
    if (ctx.session.name === "structured") return { activeTools: [] };
    if (ctx.session.name === "structured-proof") return ctx.stepNumber === 0
      ? { activeTools: ["echo", "eve__reply"] }
      : { toolChoice: { type: "tool", toolName: "eve__reply" } };
    if (ctx.stepNumber === 0) return {
      appendMessages: [{ role: "user", content: "ephemeral context" }],
      activeTools: ["echo"],
      toolChoice: { type: "tool", toolName: "echo" },
    };
    if ((await ctx.messages()).some(({ content }) => content === "ephemeral context")) {
      throw new Error("The preceding suffix was retained.");
    }
    if (ctx.steps[0]?.toolResults[0]?.output !== "saved") throw new Error("Missing prior result.");
    if (ctx.session.name === "hard-cap") return { activeTools: ["echo"] };
    if (ctx.session.name === "text-only" || ctx.session.name === "text-blocked") return { toolChoice: "none" };
    if (ctx.session.name === "text-subset") return { activeTools: ["echo"], toolChoice: "none" };
    return { activeTools: [], toolChoice: "none" };
  },
  stopWhen({ steps }) {
    const first = steps[0];
    if (first?.text === "retry stop") {
      const state = globalThis as { retryStopAttempts?: number };
      state.retryStopAttempts = (state.retryStopAttempts ?? 0) + 1;
      if (state.retryStopAttempts === 1) throw new Error("The stop request timed out.");
    }
    if (first?.text === "stop callback failed") throw new Error("Stopping failed.");
    return first !== undefined && first.text.length > 20 && first.toolResults.every(({ name, output }) => name === "echo" && output === "saved");
  },
});
