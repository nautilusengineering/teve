import { ScheduleAlreadyRunning, ScheduleNotFoundError, ScheduleOverlapPolicy } from "@temporalio/client";
import { DEFAULT_TASK_QUEUE, FIXED_SCHEDULE_WORKFLOW } from "../types.js";
const SCHEDULE_ID_PREFIX = "teve-cron:";
const RUN_ID_PREFIX = "teve-cron-run:";
export const fixedScheduleId = (agent, schedule) => `${SCHEDULE_ID_PREFIX}${agent}:${schedule}`;
/**
 * Reconciles an agent's authored fixed schedules with Temporal, preserving the paused state of existing
 * schedules.
 */
export async function syncSchedules(options) {
    const { registry, client } = options;
    const taskQueue = options.taskQueue ?? DEFAULT_TASK_QUEUE;
    const synced = { created: [], updated: [], deleted: [] };
    for (const agent of registry.names()) {
        const wanted = new Set();
        for (const [name, schedule] of registry.get(agent).fixedSchedules) {
            const scheduleId = fixedScheduleId(agent, name);
            wanted.add(scheduleId);
            const spec = { cronExpressions: [schedule.cron], timezone: schedule.timezone ?? "UTC" };
            const action = {
                type: "startWorkflow",
                workflowType: FIXED_SCHEDULE_WORKFLOW,
                taskQueue,
                workflowId: `${RUN_ID_PREFIX}${agent}:${name}`,
                args: [{ agent, schedule: name }],
            };
            try {
                await client.schedule.create({ scheduleId, spec, action, policies: { overlap: ScheduleOverlapPolicy.ALLOW_ALL } });
                synced.created.push(scheduleId);
            }
            catch (error) {
                if (!(error instanceof ScheduleAlreadyRunning))
                    throw error;
                await client.schedule.getHandle(scheduleId).update((previous) => ({ ...previous, spec, action }));
                synced.updated.push(scheduleId);
            }
        }
        const prefix = fixedScheduleId(agent, "");
        for await (const summary of client.schedule.list({ query: `ScheduleId STARTS_WITH ${JSON.stringify(prefix)}` })) {
            const { scheduleId } = summary;
            if (!scheduleId.startsWith(prefix) || wanted.has(scheduleId))
                continue;
            try {
                await client.schedule.getHandle(scheduleId).delete();
                synced.deleted.push(scheduleId);
            }
            catch (error) {
                if (!(error instanceof ScheduleNotFoundError))
                    throw error;
            }
        }
    }
    return synced;
}
