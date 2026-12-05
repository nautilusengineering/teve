// The note is adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-process/src/recovery.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
import type { ClaudeTranscriptLine } from "../types.js";
import { textOf, toolResultIds, type ToolUse, toolUses } from "./transcript.js";

function turnLines(lines: readonly ClaudeTranscriptLine[], promptId: string): ClaudeTranscriptLine[] | undefined {
  const start = lines.findIndex((line) => line.type === "user" && line.uuid === promptId);
  return start === -1 ? undefined : lines.slice(start + 1);
}

const spoken = (line: ClaudeTranscriptLine) => line.type === "assistant" || line.type === "user";

export function finishedTurn(
  lines: readonly ClaudeTranscriptLine[],
  promptId: string
): { text: string; silent: boolean } | undefined {
  const turn = turnLines(lines, promptId);
  if (turn === undefined) return undefined;
  const last = turn.findLastIndex(spoken);
  const line = turn[last];
  if (line === undefined) return undefined;
  const stopped = turn
    .slice(last + 1)
    .some((later) => (later.attachment as { type?: unknown } | undefined)?.type === "hook_stopped_continuation");
  if (stopped) return { text: "", silent: true };
  const message = line.message as { id?: unknown; stop_reason?: unknown } | undefined;
  if (line.type !== "assistant" || typeof message?.stop_reason !== "string" || message.stop_reason === "tool_use") {
    return undefined;
  }
  // Claude Code writes a failed model call as an assistant line too. That line is no answer of the model.
  if (line.isApiErrorMessage === true) return undefined;
  const answer = turn.filter(
    (other) => other.type === "assistant" && (other.message as { id?: unknown } | undefined)?.id === message.id
  );
  const text = answer.map(textOf).join("");
  // The line of the model's thinking can arrive before the line of its text. The answer is then not whole.
  return text === "" ? undefined : { text, silent: false };
}

export function openCalls(lines: readonly ClaudeTranscriptLine[], promptId: string): ToolUse[] {
  const turn = turnLines(lines, promptId) ?? [];
  const answered = new Set(turn.flatMap(toolResultIds));
  return turn.flatMap(toolUses).filter((call) => !answered.has(call.callId));
}

export interface RecoveryCall extends ToolUse {
  status: "completed" | "failed" | "not-started";
  text?: string;
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more characters]`;
const shown = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)));
const indent = (text: string) => text.split("\n").map((line) => `    ${line}`);

function describe(call: RecoveryCall, max: number): string[] {
  const head = `- ${call.name}(${clip(shown(call.input), 300)}), call ${call.callId}:`;
  switch (call.status) {
    case "completed":
      return [`${head} completed. Its result:`, ...indent(clip(call.text ?? "", max))];
    case "failed":
      return [`${head} failed: ${clip(call.text ?? "failed", max)}`];
    case "not-started":
      return [`${head} was not started. Call it again if you still need it.`];
  }
}

export function recoveryNote(calls: readonly RecoveryCall[], clipChars = 20_000): string {
  return [
    "[Recovery] Your previous turn was interrupted: the process running it stopped, and this session was resumed from its durable log.",
    "",
    ...(calls.length === 0
      ? ["No tool call was waiting for a result."]
      : ["What the log records about the tool calls that had no result yet:", ...calls.flatMap((call) => describe(call, clipChars))]),
    "",
    "A completed call took effect once, so do not repeat it for its effect. Carry on with the task.",
  ].join("\n");
}
