import { Context } from "@temporalio/activity";
import { defineTool } from "@nautilusengineering/teve";
import { count, other } from "../state.js";

export default defineTool({
  description: "Read or increment a counter.",
  retries: 1,
  inputSchema: { type: "object", properties: {
    operation: { enum: ["read", "add", "fail", "retry", "wait", "other"] },
  }, required: ["operation"] },
  async *execute({ operation }, ctx) {
    const handle = operation === "other" ? other : count;
    if (operation !== "read") handle.update((value) => value + 1);
    if (operation === "fail") throw new Error("failed after writing");
    if (operation === "retry") {
      const attempt = Context.current().info.attempt;
      if (attempt === 1) throw new Error("retry after writing");
      yield { count: handle.get(), attempt };
      return;
    }
    if (operation === "wait") {
      yield "waiting after writing";
      if (!ctx.abortSignal.aborted) {
        await new Promise<void>((resolve) => ctx.abortSignal.addEventListener("abort", () => resolve(), { once: true }));
      }
    }
    yield handle.get();
  },
});
