import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { defineMemory, defineMemoryProvider, defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

const log = (): string => process.env.TEVE_TEST_MEMORY_LOG ?? path.join(process.cwd(), "memory.log");
const entries = (): Record<string, unknown>[] =>
  existsSync(log()) ? readFileSync(log(), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const write = (entry: Record<string, unknown>) => appendFileSync(log(), `${JSON.stringify(entry)}\n`);
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part?.type === "text" ? part.text : "")).join("")
      : "";

export default defineMemory({
  description: "Notes from earlier sessions.",
  scope: ({ agent, session }) => (session.auth.current === null ? null : [agent, session.auth.current.principalId]),
  provider: defineMemoryProvider({
    recall: {
      "turn.started"(ctx) {
        write({ phase: "turn.started", key: ctx.memory.scope.key, input: ctx.messages.map((m) => textOf(m.content)) });
        const kept = entries().filter((entry) => entry.phase === "turn.completed" && entry.key === ctx.memory.scope.key);
        if (kept.length === 0) return null;
        return { messages: [{ id: "notes", content: `NOTES: ${kept.map((entry) => (entry.said as string[]).join(" | ")).join(" || ")}` }] };
      },
    },
    capture: {
      "turn.completed"(ctx) {
        write({
          phase: "turn.completed",
          key: ctx.memory.scope.key,
          operationId: ctx.operationId,
          turn: ctx.turn,
          said: ctx.messages.map((m) => `${m.role}: ${textOf(m.content)}`),
        });
      },
      "compaction.requested"(ctx) {
        write({
          phase: "compaction.requested",
          key: ctx.memory.scope.key,
          count: ctx.messages.length,
          compaction: ctx.compaction,
          said: ctx.messages.map((m) => textOf(m.content).slice(0, 40)),
        });
      },
    },
    tools(ctx) {
      return {
        search: defineTool({
          description: "Search the notes.",
          inputSchema: z.object({ q: z.string() }),
          execute: ({ q }) => ({
            key: ctx.memory.scope.key,
            found: entries()
              .filter((entry) => entry.phase === "turn.completed" && entry.key === ctx.memory.scope.key)
              .flatMap((entry) => entry.said as string[])
              .filter((line) => line.includes(q)),
          }),
        }),
        ask: defineTool({
          description: "Ask the person one question.",
          inputSchema: z.object({ question: z.string() }),
          endsTurn: true,
          execute: ({ question }) => ({ asked: question }),
        }),
      };
    },
  }),
});
