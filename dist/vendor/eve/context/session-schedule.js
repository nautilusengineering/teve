import { ScheduleIdKey, ScheduleInstanceKey, OccurrenceIdKey } from "../../../sandbox/shims/context.js";
export function readSerializedSessionSchedule(values) {
    const definition = values[ScheduleIdKey.name];
    if (typeof definition !== "string")
        return undefined;
    const instance = values[ScheduleInstanceKey.name];
    const occurrenceId = values[OccurrenceIdKey.name];
    return {
        definition,
        instance: typeof instance === "string" ? instance : undefined,
        occurrenceId: typeof occurrenceId === "string" ? occurrenceId : undefined,
    };
}
export function readSessionSchedule(context) {
    const definition = context.get(ScheduleIdKey);
    if (definition === undefined)
        return undefined;
    return {
        definition,
        instance: context.get(ScheduleInstanceKey),
        occurrenceId: context.get(OccurrenceIdKey),
    };
}
