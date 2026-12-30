import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import type { JSONValue } from "ai";
import { utf8Length } from "../shared.js";
import { EVENTS_TOPIC, type PublishedEvent } from "../types.js";

const PROGRESS_INTERVAL_MS = 1_000;
const PROGRESS_MAX_BYTES = 16 * 1024;

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, Symbol.asyncIterator) === "function";

export interface ProgressPublisher {
  start(label: string): void;
  publish(update: unknown, label?: string): void;
  close(): Promise<void>;
}

export function callProgress(callId: string, signal: AbortSignal, warn: (message: string) => void): ProgressPublisher {
  let stream: WorkflowStreamClient | undefined;
  let pending: { output: JSONValue; label?: string } | undefined;
  let timer: NodeJS.Timeout | undefined;
  let sentAt = 0;
  let sent: string | undefined;
  let warned = false;
  const emit = (output: JSONValue, label?: string) => {
    if (signal.aborted) return;
    try {
      stream ??= WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" });
      stream.topic<PublishedEvent>(EVENTS_TOPIC).publish({
        type: "call.progress", callId, output, ...(label !== undefined && { label }), at: Date.now(),
      });
    } catch {
      warn("A progress update was not published.");
    }
  };
  const send = () => {
    timer = undefined;
    if (pending === undefined || signal.aborted) return;
    emit(pending.output, pending.label);
    pending = undefined;
    sentAt = Date.now();
  };
  return {
    start(label) {
      emit(null, label);
    },
    publish(update, label) {
      const json = JSON.stringify(update);
      if (json === undefined || json === sent) return;
      if (utf8Length(json) > PROGRESS_MAX_BYTES) {
        if (!warned) warn(`A progress update over ${PROGRESS_MAX_BYTES / 1024} KiB was not published. Yield a short status, and return the full result.`);
        warned = true;
        return;
      }
      sent = json;
      pending = { output: JSON.parse(json) as JSONValue, label };
      if (timer !== undefined) return;
      const wait = sentAt + PROGRESS_INTERVAL_MS - Date.now();
      if (wait <= 0) send();
      else timer = setTimeout(send, wait);
    },
    async close() {
      clearTimeout(timer);
      pending = undefined;
      try {
        await stream?.[Symbol.asyncDispose]();
      } catch (error) {
        warn(`A progress update was not published. ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}

export async function toolOutputOf(result: unknown, report?: (update: unknown) => void): Promise<unknown> {
  const settled = await result;
  if (!isAsyncIterable(settled)) return settled;
  const updates = settled[Symbol.asyncIterator]();
  let last: unknown;
  let done = false;
  try {
    for (;;) {
      const next = await updates.next();
      if (next.done) {
        done = true;
        return next.value === undefined ? last : next.value;
      }
      last = next.value;
      report?.(last);
    }
  } finally {
    if (!done) await updates.return?.();
  }
}
