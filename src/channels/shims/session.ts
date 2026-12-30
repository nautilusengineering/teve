import { type WorkflowHandle, WorkflowNotFoundError } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { EVENTS_QUERY, EVENTS_TOPIC, type EventsPage } from "../../types.js";
import {
  INVOCATION_OWNER_ATTRIBUTE,
  INVOCATION_TOKEN_ATTRIBUTE,
  invocationOwnerKey,
} from "../../vendor/eve/execution/invocation/metadata.js";
import type { StoredLine } from "../../vendor/eve/protocol/session-events/envelope.js";
import { currentSessionHost, sessionOperations } from "../session.js";
import { sessionLineTranslator } from "../session-lines.js";
import type { SessionAuthContext } from "./channel.js";

function sessionOf(sessionId: string): { workflowId: string; handle: WorkflowHandle; stream: WorkflowStreamClient } {
  const host = currentSessionHost();
  const workflowId = sessionOperations(host).workflowIdOf(sessionId);
  return {
    workflowId,
    handle: host.client.workflow.getHandle(workflowId),
    stream: WorkflowStreamClient.create(host.client, workflowId),
  };
}

const missing = <T>(fallback: T) => (error: unknown): T => {
  if (error instanceof WorkflowNotFoundError) return fallback;
  throw error;
};

export interface OwnedRun {
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly attributes: Readonly<Record<string, string | undefined>>;
}

export async function readOwnedInvocationRun(
  sessionId: string,
  auth: SessionAuthContext | null,
  _request?: Request
): Promise<OwnedRun | undefined> {
  const described = await sessionOf(sessionId).handle.describe().catch(missing(undefined));
  const token = described?.memo?.[INVOCATION_TOKEN_ATTRIBUTE];
  const owner = described?.memo?.[INVOCATION_OWNER_ATTRIBUTE];
  if (described === undefined || typeof token !== "string" || owner !== invocationOwnerKey(auth)) return undefined;
  const { name } = described.status;
  return {
    status: name === "RUNNING" ? "running" : name === "COMPLETED" ? "completed" : name === "CANCELLED" ? "cancelled" : "failed",
    attributes: { [INVOCATION_TOKEN_ATTRIBUTE]: token, [INVOCATION_OWNER_ATTRIBUTE]: owner },
  };
}

export const invocationContinuationToken = (run: OwnedRun): string | undefined =>
  run.attributes[INVOCATION_TOKEN_ATTRIBUTE];

export interface SessionEventStreamOptions {
  readonly follow?: boolean;
  readonly signal?: AbortSignal;
}

export interface PositionedLine {
  readonly position: number;
  readonly line: StoredLine | undefined;
  readonly record: unknown;
}

export async function readSessionStreamTailIndex(sessionId: string): Promise<number> {
  return await sessionOf(sessionId).stream.getOffset().catch(missing(0));
}

const PAUSES_MS = [100, 200, 400, 800, 1_000];

function left(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(true);
    const stop = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * A2A readers need a line at the tail before they consider a session current. Emit an empty tail line
 * when the last event has no projection.
 */
export async function* streamSessionLines(
  sessionId: string,
  options: SessionEventStreamOptions = {}
): AsyncGenerator<PositionedLine, void, undefined> {
  const { follow = true, signal } = options;
  if (signal?.aborted) return;
  const { workflowId, handle } = sessionOf(sessionId);
  const lineOf = sessionLineTranslator(workflowId);
  const now = () => new Date().toISOString();
  const positioned = (position: number, line: unknown): PositionedLine => ({ position, line: line as StoredLine, record: line });
  const ended = (position: number) =>
    positioned(position, { at: now(), facts: [{ type: "session.ended", data: { outcome: "completed" } }] });

  yield positioned(0, { at: now(), facts: [{ type: "session.started", data: {} }] });
  let from = 0;
  let last = 0;
  for (let quiet = 0, current = false; ; ) {
    const running = await handle.describe().then((described) => described.status.name === "RUNNING", missing(undefined));
    if (running === undefined) {
      yield ended(last + 1);
      return;
    }
    let end = from;
    let events = 0;
    for (let more = true; more; ) {
      // A closed session answers a Query too, for as long as Temporal keeps its history.
      const page = await handle.query<EventsPage, [number]>(EVENTS_QUERY, from);
      for (const [offset, event] of page.events) {
        const line = lineOf({ topic: EVENTS_TOPIC, data: event, offset });
        if (line === undefined) continue;
        last = offset + 1;
        yield positioned(last, line);
        if ("facts" in line && line.facts.some((fact) => fact.type === "session.ended")) return;
      }
      events += page.events.length;
      from = page.next;
      end = page.end;
      more = page.next < page.end;
    }
    if (!running) {
      yield ended(Math.max(last, end) + 1);
      return;
    }
    if (!current && last < end) yield positioned(end, { at: now(), facts: [] });
    current = true;
    if (!follow) return;
    quiet = events > 0 ? 0 : quiet + 1;
    if (await left(PAUSES_MS[Math.min(quiet, PAUSES_MS.length - 1)] as number, signal)) return;
  }
}
