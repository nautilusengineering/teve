import type { ModelMessage } from "ai";

export interface ToolArtifact {
  kind: "media" | "result";
  handle: string;
  mediaType: string;
  size: number;
  filename?: string;
}

export interface ToolMediaPart {
  type: "file";
  data: {
    type: "reference";
    reference: { teve: string };
    size?: number;
    width?: number;
    height?: number;
    pages?: number;
  };
  mediaType: string;
  filename?: string;
}

export function toolMediaHandle(part: { type: string; data?: unknown }): string | undefined {
  if (part.type !== "file" || typeof part.data !== "object" || part.data === null) return undefined;
  const data = part.data as { type?: string; reference?: { teve?: unknown } };
  return data.type === "reference" && typeof data.reference?.teve === "string" ? data.reference.teve : undefined;
}

function mediaParts(messages: ModelMessage[], newest = false): Map<string, ToolMediaPart> {
  const refs = new Map<string, ToolMediaPart>();
  const add = (part: { type: string; data?: unknown }) => {
    const handle = toolMediaHandle(part);
    if (handle === undefined) return;
    if (newest) refs.delete(handle);
    refs.set(handle, part as ToolMediaPart);
  };
  for (const message of messages) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      add(part);
      if (part.type === "tool-result" && part.output.type === "content") part.output.value.forEach(add);
    }
  }
  return refs;
}

export function toolMediaHandles(messages: ModelMessage[]): Set<string> {
  return new Set(mediaParts(messages).keys());
}

export function retainToolMedia(before: ModelMessage[], after: ModelMessage[], newestLimit?: number): ModelMessage[] {
  const refs = mediaParts(before, newestLimit !== undefined);
  if (refs.size === 0) return after;
  const kept = mediaParts(after);
  const dropped = [...refs].flatMap(([handle, part]) => kept.has(handle) ? [] : [part]);
  const missing = newestLimit === undefined ? dropped.slice(0, 16) : dropped.slice(-newestLimit);
  if (missing.length === 0) return after;
  return [
    ...after.slice(0, 2),
    { role: "user", content: [{ type: "text", text: "Files retained from earlier tool results:" }, ...missing] },
    ...after.slice(2),
  ];
}

export function artifactLabel(part: { mediaType: string; filename?: string }): string {
  return `Tool file ${part.filename ?? "without a name"} (${part.mediaType})`;
}

const CLAUDE_IMAGE = /Tool image \((image\/[a-z]+)\) stored as ([a-f0-9]{64})\./;
const CLAUDE_IMAGE_LINE = new RegExp(`^${CLAUDE_IMAGE.source}$`);
const CLAUDE_IMAGES = new RegExp(CLAUDE_IMAGE.source, "g");

export const claudeImageMarker = (handle: string, mediaType: string): string => `Tool image (${mediaType}) stored as ${handle}.`;

export function parseClaudeImageMarker(text: string): { handle: string; mediaType: string } | undefined {
  const [, mediaType, handle] = CLAUDE_IMAGE_LINE.exec(text) ?? [];
  return mediaType === undefined || handle === undefined ? undefined : { handle, mediaType };
}

export function claudeImageHandles(value: unknown): string[] {
  return [...new Set([...(JSON.stringify(value) ?? "").matchAll(CLAUDE_IMAGES)].map((match) => match[2]!))];
}
