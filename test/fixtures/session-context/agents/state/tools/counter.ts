import { setTimeout } from "node:timers/promises";
import { Context } from "@temporalio/activity";
import { defineTool } from "@nautilusengineering/teve";
import { defineState } from "@nautilusengineering/teve/context";
import { count, other } from "../state.js";

const large = defineState("test.large", () => ({ padding: "x".repeat(65_200), count: 0 }));

const firstReadRun = defineState("test.first-read-run", () => Context.current().info.workflowExecution!.runId);

export default defineTool({
  description: "Read or increment a counter.",
  retries: 1,
  inputSchema: { type: "object", properties: {
    operation: { enum: ["read", "read-run", "add", "fail", "retry", "wait", "other", "crash", "cancel-after", "copy", "large", "large-read"] },
  }, required: ["operation"] },
  async *execute({ operation }, ctx) {
    if (operation === "read-run") return firstReadRun.get();
    if (operation === "large" || operation === "large-read") {
      if (operation === "large") large.update((value) => ({ ...value, count: value.count + 1 }));
      return large.get().count;
    }
    if (operation === "copy") {
      const observed = count.get();
      await setTimeout(150);
      other.update(() => observed);
      return { observed };
    }
    const handle = operation === "other" ? other : count;
    if (operation !== "read") handle.update((value) => value + 1);
    if (operation === "fail") throw new Error("failed after writing");
    if (operation === "crash") return { count: handle.get(), attempt: Context.current().info.attempt };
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
