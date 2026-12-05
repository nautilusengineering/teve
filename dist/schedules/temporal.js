import { ScheduleAlreadyRunning, ScheduleNotFoundError, ScheduleOverlapPolicy, } from "@temporalio/client";
import { contextStorage } from "../sandbox/shims/context.js";
import { OCCURRENCE_WORKFLOW } from "../types.js";
import { ScheduleHostKey } from "./shims/eve.js";
const SCHEDULE_ID_PREFIX = "teve-schedule:";
const OCCURRENCE_ID_PREFIX = "teve-occurrence:";
const DEFAULT_PAGE = 20;
const MONTHS = [
    "JANUARY",
    "FEBRUARY",
    "MARCH",
    "APRIL",
    "MAY",
    "JUNE",
    "JULY",
    "AUGUST",
    "SEPTEMBER",
    "OCTOBER",
    "NOVEMBER",
    "DECEMBER",
];
function toSpec(expression) {
    const timezone = expression.timezone ?? "UTC";
    if (expression.type === "cron") {
        return {
            cronExpressions: [expression.cron],
            timezone,
            ...(expression.jitter !== undefined && { jitter: `${expression.jitter} minutes` }),
        };
    }
    const [year, month, day, hour, minute] = (/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(expression.at) ?? [])
        .slice(1)
        .map(Number);
    // A calendar spec for a day that does not exist, such as February 30, would never fire.
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
    const real = date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day &&
        date.getUTCHours() === hour &&
        date.getUTCMinutes() === minute;
    if (!real)
        throw new Error(`"${expression.at}" is not a date and a time that exist.`);
    return {
        calendars: [{ year, month: MONTHS[month - 1], dayOfMonth: day, hour, minute, second: 0 }],
        timezone,
    };
}
function host() {
    const found = contextStorage.getStore()?.get(ScheduleHostKey);
    if (found === undefined) {
        throw new Error("temporalScheduleProvider() works only inside a tool call and inside the `run` of a schedule.");
    }
    return found;
}
const scheduleIdOf = (context, name) => `${SCHEDULE_ID_PREFIX}${context.namespace}:${name}`;
const handleOf = (context, name) => host().client.schedule.getHandle(scheduleIdOf(context, name));
const notFound = (name) => new Error(`Schedule ${JSON.stringify(name)} was not found.`);
async function found(call, absent) {
    try {
        return await call();
    }
    catch (error) {
        if (error instanceof ScheduleNotFoundError)
            return absent();
        throw error;
    }
}
const storedIn = (description) => description.action.args?.[0];
function toRecord(description) {
    const { expression, name } = storedIn(description);
    // Temporal lists no next time for a one-time schedule whose time has passed.
    const completed = expression.type === "single" && description.info.nextActionTimes.length === 0;
    const { createdAt, lastUpdatedAt } = description.info;
    return {
        createdAt: createdAt.getTime(),
        expression,
        name,
        scheduleId: description.scheduleId,
        state: completed ? "completed" : description.state.paused ? "inactive" : "active",
        updatedAt: (lastUpdatedAt ?? createdAt).getTime(),
    };
}
async function read(context, name) {
    return await found(async () => toRecord(await handleOf(context, name).describe()), () => null);
}
async function required(context, name) {
    const record = await read(context, name);
    if (record === null)
        throw notFound(name);
    return record;
}
/** Stores dynamic schedules in Temporal. Each firing starts a workflow on the worker's task queue. */
export function temporalScheduleProvider() {
    return {
        kind: "temporal",
        validateExpression(expression) {
            toSpec(expression);
        },
        async create(context, schedule) {
            const { client, taskQueue, agent } = host();
            const scheduleId = scheduleIdOf(context, schedule.name);
            const stored = {
                agent,
                collection: context.collection,
                namespace: context.namespace,
                name: schedule.name,
                scheduleId,
                expression: schedule.expression,
                payload: schedule.payload,
            };
            try {
                const handle = await client.schedule.create({
                    scheduleId,
                    spec: toSpec(schedule.expression),
                    action: {
                        type: "startWorkflow",
                        workflowType: OCCURRENCE_WORKFLOW,
                        taskQueue,
                        workflowId: `${OCCURRENCE_ID_PREFIX}${context.namespace}:${schedule.name}`,
                        args: [stored],
                    },
                    policies: { overlap: ScheduleOverlapPolicy.ALLOW_ALL },
                });
                return toRecord(await handle.describe());
            }
            catch (error) {
                if (error instanceof ScheduleAlreadyRunning) {
                    throw new Error(`Schedule ${JSON.stringify(schedule.name)} already exists.`);
                }
                throw error;
            }
        },
        async list(context, query) {
            const { client } = host();
            const prefix = scheduleIdOf(context, "");
            const names = [];
            for await (const summary of client.schedule.list({ query: `ScheduleId STARTS_WITH ${JSON.stringify(prefix)}` })) {
                if (summary.scheduleId.startsWith(prefix))
                    names.push(summary.scheduleId.slice(prefix.length));
            }
            names.sort();
            const start = query.cursor === undefined ? 0 : Number(query.cursor);
            if (!Number.isSafeInteger(start) || start < 0)
                throw new Error("Invalid schedule cursor.");
            const page = names.slice(start, start + (query.limit ?? DEFAULT_PAGE));
            const records = await Promise.all(page.map((name) => read(context, name)));
            const next = start + page.length;
            return {
                cursor: next < names.length ? String(next) : null,
                data: records.filter((record) => record !== null),
            };
        },
        get: read,
        async update(context, name, patch) {
            await found(() => handleOf(context, name).update((previous) => {
                const stored = {
                    ...storedIn(previous),
                    ...(patch.expression !== undefined && { expression: patch.expression }),
                    ...(patch.payload !== undefined && { payload: patch.payload }),
                };
                return {
                    ...previous,
                    ...(patch.expression !== undefined && { spec: toSpec(patch.expression) }),
                    action: { ...previous.action, args: [stored] },
                };
            }), () => {
                throw notFound(name);
            });
            return await required(context, name);
        },
        async enable(context, name) {
            await found(() => handleOf(context, name).unpause(), () => {
                throw notFound(name);
            });
            return await required(context, name);
        },
        async disable(context, name) {
            await found(() => handleOf(context, name).pause(), () => {
                throw notFound(name);
            });
            return await required(context, name);
        },
        async invoke(context, name) {
            const record = await required(context, name);
            if (record.state === "completed")
                throw new Error(`Completed schedule ${JSON.stringify(name)} cannot be invoked.`);
            // Temporal runs a trigger of a paused schedule too.
            await handleOf(context, name).trigger(ScheduleOverlapPolicy.ALLOW_ALL);
        },
        async delete(context, name) {
            return await found(async () => {
                await handleOf(context, name).delete();
                return true;
            }, () => false);
        },
    };
}
