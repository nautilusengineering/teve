// Adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-claude-code/src/store.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
import type { ClaudeTranscriptLine } from "../types.js";

export interface SessionKey {
  projectKey: string;
  sessionId: string;
  subpath?: string;
}

interface Block {
  type?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  tool_use_id?: unknown;
  text?: unknown;
}

function blocks(line: ClaudeTranscriptLine): Block[] {
  const content = (line.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

export interface ToolUse {
  callId: string;
  name: string;
  input: unknown;
}

export function toolUses(line: ClaudeTranscriptLine): ToolUse[] {
  if (line.type !== "assistant") return [];
  return blocks(line).flatMap((block) =>
    block.type === "tool_use" && typeof block.id === "string"
      ? [{ callId: block.id, name: typeof block.name === "string" ? block.name : "", input: block.input }]
      : []
  );
}

export function toolResultIds(line: ClaudeTranscriptLine): string[] {
  if (line.type !== "user") return [];
  return blocks(line).flatMap((block) =>
    block.type === "tool_result" && typeof block.tool_use_id === "string" ? [block.tool_use_id] : []
  );
}

export function textOf(line: ClaudeTranscriptLine): string {
  return blocks(line)
    .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join("");
}

export function foldedMessage(line: ClaudeTranscriptLine): string | undefined {
  if (line.type !== "attachment") return undefined;
  const attachment = line.attachment as { type?: unknown; source_uuid?: unknown } | undefined;
  return attachment?.type === "queued_command" && typeof attachment.source_uuid === "string" ? attachment.source_uuid : undefined;
}

export const lineBytes = (line: ClaudeTranscriptLine): number => Buffer.byteLength(JSON.stringify(line));

/** The most bytes of transcript in one message to the workflow. Temporal limits a payload to 2 MB. */
const BATCH_BYTES = 256 * 1024;

export interface TranscriptOptions {
  loaded: ClaudeTranscriptLine[];
  dehydrate?(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
  send(lines: ClaudeTranscriptLine[], bytes: number): Promise<void>;
  onFailure(error: unknown): void;
  coalesceMs?: number;
}

export class WorkflowTranscript {
  private readonly lines: ClaudeTranscriptLine[];
  private readonly calls = new Set<string>();
  private readonly users = new Set<string>();
  private readonly folds = new Set<string>();
  private readonly waiters = new Map<string, (() => void)[]>();
  private held: ClaudeTranscriptLine[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<void> = Promise.resolve();
  private failed = false;
  private readonly coalesceMs: number;

  constructor(private readonly options: TranscriptOptions) {
    this.lines = [...options.loaded];
    this.coalesceMs = options.coalesceMs ?? 150;
    for (const line of this.lines) this.note(line);
  }

  all(): readonly ClaudeTranscriptLine[] {
    return this.lines;
  }

  /**
   * Whether the session holds a transcript to resume: one with a message in
   * it. Lines from before a crash can be queue operations alone, and Claude
   * Code refuses to resume those. Such a session starts again under the same ID.
   */
  get hasSession(): boolean {
    return this.options.loaded.some((line) => (line.type === "user" || line.type === "assistant") && Boolean(line.uuid));
  }

  hasUser(uuid: string): boolean {
    return this.users.has(uuid);
  }

  folded(uuid: string): boolean {
    return this.folds.has(uuid);
  }

  async append(key: SessionKey, entries: ClaudeTranscriptLine[]): Promise<void> {
    if (key.subpath !== undefined || this.failed) return;
    for (const line of entries) {
      this.lines.push(line);
      this.held.push(line);
      this.note(line);
    }
    if (this.coalesceMs <= 0) this.release();
    else this.timer ??= setTimeout(() => this.release(), this.coalesceMs);
  }

  async load(key: SessionKey): Promise<ClaudeTranscriptLine[] | null> {
    return key.subpath === undefined && this.options.loaded.length > 0 ? [...this.options.loaded] : null;
  }

  async flush(): Promise<void> {
    this.release();
    await this.sending;
    if (this.failed) throw new Error("The session did not take the transcript of the turn.");
  }

  /**
   * Wait for the tool call's transcript entry to reach workflow history before executing it. On timeout
   * the call stays unexecuted.
   */
  async barrier(callId: string, timeoutMs: number): Promise<void> {
    if (!this.calls.has(callId)) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const others = this.waiters.get(callId)?.filter((waiter) => waiter !== done) ?? [];
          if (others.length > 0) this.waiters.set(callId, others);
          else this.waiters.delete(callId);
          reject(new Error(`the transcript line of tool call ${callId} did not arrive within ${timeoutMs} ms`));
        }, timeoutMs);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiters.set(callId, [...(this.waiters.get(callId) ?? []), done]);
      });
    }
    await this.flush();
  }

  private release(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const lines = this.held.splice(0);
    if (lines.length === 0) return;
    this.sending = this.sending.then(async () => {
      if (this.failed) return;
      try {
        await this.sendLines(lines);
      } catch (error) {
        this.failed = true;
        this.options.onFailure(error);
      }
    });
  }

  private async sendLines(lines: ClaudeTranscriptLine[]): Promise<void> {
    let batch: ClaudeTranscriptLine[] = [];
    let bytes = 0;
    for (const held of lines) {
      const line = this.options.dehydrate === undefined ? held : await this.options.dehydrate(held);
      const size = lineBytes(line);
      if (batch.length > 0 && bytes + size > BATCH_BYTES) {
        await this.options.send(batch, bytes);
        batch = [];
        bytes = 0;
      }
      batch.push(line);
      bytes += size;
    }
    if (batch.length > 0) await this.options.send(batch, bytes);
  }

  private note(line: ClaudeTranscriptLine): void {
    if (line.type === "user" && line.uuid) this.users.add(line.uuid);
    const folded = foldedMessage(line);
    if (folded !== undefined) {
      this.users.add(folded);
      this.folds.add(folded);
    }
    for (const { callId } of toolUses(line)) {
      this.calls.add(callId);
      for (const waiter of this.waiters.get(callId) ?? []) waiter();
      this.waiters.delete(callId);
    }
  }
}
