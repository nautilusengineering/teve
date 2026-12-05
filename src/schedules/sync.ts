import { type Client, ScheduleAlreadyRunning, ScheduleNotFoundError, ScheduleOverlapPolicy } from "@temporalio/client";
import type { AgentRegistry } from "../loader.js";
import { DEFAULT_TASK_QUEUE, FIXED_SCHEDULE_WORKFLOW, type FixedScheduleInput } from "../types.js";

const SCHEDULE_ID_PREFIX = "teve-cron:";
const RUN_ID_PREFIX = "teve-cron-run:";

export const fixedScheduleId = (agent: string, schedule: string): string => `${SCHEDULE_ID_PREFIX}${agent}:${schedule}`;

export interface SyncSchedulesOptions {
  registry: AgentRegistry;
  client: Client;
  taskQueue?: string;
}

export interface SyncedSchedules {
  created: string[];
  updated: string[];
  deleted: string[];
}

/**
 * Reconciles an agent's authored fixed schedules with Temporal, preserving the paused state of existing
 * schedules.
 */
export async function syncSchedules(options: SyncSchedulesOptions): Promise<SyncedSchedules> {
  const { registry, client } = options;
  const taskQueue = options.taskQueue ?? DEFAULT_TASK_QUEUE;
  const synced: SyncedSchedules = { created: [], updated: [], deleted: [] };

  for (const agent of registry.names()) {
    const wanted = new Set<string>();
    for (const [name, schedule] of registry.get(agent).fixedSchedules) {
      const scheduleId = fixedScheduleId(agent, name);
      wanted.add(scheduleId);
      const spec = { cronExpressions: [schedule.cron], timezone: schedule.timezone ?? "UTC" };
      const action = {
        type: "startWorkflow" as const,
        workflowType: FIXED_SCHEDULE_WORKFLOW,
        taskQueue,
        workflowId: `${RUN_ID_PREFIX}${agent}:${name}`,
        args: [{ agent, schedule: name } satisfies FixedScheduleInput],
      };
      try {
        await client.schedule.create({ scheduleId, spec, action, policies: { overlap: ScheduleOverlapPolicy.ALLOW_ALL } });
        synced.created.push(scheduleId);
      } catch (error) {
        if (!(error instanceof ScheduleAlreadyRunning)) throw error;
        await client.schedule.getHandle(scheduleId).update((previous) => ({ ...previous, spec, action }));
        synced.updated.push(scheduleId);
      }
    }

    const prefix = fixedScheduleId(agent, "");
    for await (const summary of client.schedule.list({ query: `ScheduleId STARTS_WITH ${JSON.stringify(prefix)}` })) {
      const { scheduleId } = summary;
      if (!scheduleId.startsWith(prefix) || wanted.has(scheduleId)) continue;
      try {
        await client.schedule.getHandle(scheduleId).delete();
        synced.deleted.push(scheduleId);
      } catch (error) {
        if (!(error instanceof ScheduleNotFoundError)) throw error;
      }
    }
  }
  return synced;
}
