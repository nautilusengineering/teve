import type { Client } from "@temporalio/client";
import { fitStringPrefix, utf8Length } from "../shared.js";
import { validChildBinding } from "../execution/tasks/path.js";
import type { TaskRuntime } from "../execution/tasks/runtime.js";
import { sameChild } from "../execution/tasks/table.js";
import { CHILD_BINDING_QUERY, TASK_BINDING_QUERY, type ChildBinding } from "../execution/tasks/types.js";
import { EVENTS_QUERY, type EventsPage } from "../types.js";

type Lookup = Parameters<TaskRuntime["binding"]>[0];
type BoundTask = NonNullable<ReturnType<TaskRuntime["binding"]>>;

export interface TaskReadCursor {
  eventIndex: number;
  textOffset: number;
}

const SNAPSHOT_EVENT_BYTES = 32 * 1024 - 256;
type TaskEventItem = EventsPage["events"][number];

export interface TaskSnapshot {
  taskId: string;
  status: BoundTask["status"];
  events: EventsPage["events"];
  truncated: boolean;
  next?: TaskReadCursor;
}

const unavailable = () => new Error("This delegated session is unavailable to the caller.");

export async function boundTask(client: Client, parentWorkflowId: string, request: Lookup): Promise<BoundTask> {
  const linked = await client.workflow.getHandle(parentWorkflowId)
    .query<BoundTask | undefined, [Lookup]>(TASK_BINDING_QUERY, request).catch(() => undefined);
  const binding = linked?.binding;
  if (linked === undefined || binding === undefined || binding.parent.sessionId !== parentWorkflowId ||
      !validChildBinding(binding, binding.workflowId)) throw unavailable();
  const child = await client.workflow.getHandle(binding.workflowId)
    .query<ChildBinding>(CHILD_BINDING_QUERY).catch(() => undefined);
  if (child === undefined || !sameChild(child, binding)) throw unavailable();
  return linked;
}

function readReplyChunk([eventIndex, event]: TaskEventItem, start: number, budget: number) {
  if (event.type !== "turn.end" || start >= event.text.length) return;
  const tail = event.text.slice(start);
  const excerpt = (n: number): TaskEventItem => [eventIndex, { ...event, text: tail.slice(0, n) }];
  const low = fitStringPrefix(tail, budget, (middle) => utf8Length(JSON.stringify(excerpt(middle))) + 1 <= budget);
  if (low <= 0) return;
  const textOffset = start + low;
  return {
    item: excerpt(low),
    ...(textOffset < event.text.length && { next: { eventIndex, textOffset } }),
  };
}

export async function readTaskSnapshot(
  client: Client, parentWorkflowId: string, request: Lookup & { taskId: string; cursor?: TaskReadCursor },
): Promise<TaskSnapshot> {
  const { cursor } = request;
  if (cursor !== undefined && (!Number.isSafeInteger(cursor?.eventIndex) || cursor.eventIndex < 0 ||
      cursor.eventIndex >= Number.MAX_SAFE_INTEGER || !Number.isSafeInteger(cursor.textOffset) || cursor.textOffset < 1)) {
    throw new Error("Invalid task read cursor.");
  }
  const { binding, status } = await boundTask(client, parentWorkflowId, request);
  const child = client.workflow.getHandle(binding.workflowId);
  if (cursor !== undefined) {
    const page = await child.query<EventsPage, [number, number]>(EVENTS_QUERY, cursor.eventIndex, cursor.eventIndex + 1);
    const chunk = page.events[0] && readReplyChunk(page.events[0], cursor.textOffset, SNAPSHOT_EVENT_BYTES);
    if (chunk === undefined) throw unavailable();
    return { taskId: request.taskId, status, events: [chunk.item], truncated: chunk.next !== undefined,
      ...(chunk.next !== undefined && { next: chunk.next }) };
  }

  const page = await child.query<EventsPage, [number, number]>(EVENTS_QUERY, 0, Number.MAX_SAFE_INTEGER);
  const events: EventsPage["events"] = [];
  let bytes = 0;
  let next: TaskReadCursor | undefined;
  for (const item of page.events.toReversed()) {
    if (events.length === 40) break;
    const size = utf8Length(JSON.stringify(item)) + 1;
    if (bytes + size > SNAPSHOT_EVENT_BYTES) {
      const chunk = readReplyChunk(item, 0, SNAPSHOT_EVENT_BYTES - bytes);
      if (chunk !== undefined) {
        events.push(chunk.item);
        next = chunk.next;
      }
      break;
    }
    events.push(item);
    bytes += size;
  }
  return {
    taskId: request.taskId, status, events: events.reverse(),
    truncated: next !== undefined || events.length < page.events.length || (page.events[0]?.[0] ?? 0) > 0,
    ...(next !== undefined && { next }),
  };
}
