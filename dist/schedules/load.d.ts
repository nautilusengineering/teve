import type { ToolDefinition } from "../define.js";
import type { ScheduleRunHandler } from "./shims/eve.js";
import type { DynamicSchedulesDefinition } from "../vendor/eve/schedules/subscription.js";
export interface LoadedSchedules {
    definition: DynamicSchedulesDefinition<any, any, any>;
    logicalPath: string;
}
export interface FixedSchedule {
    cron: string;
    timezone?: string;
    content?: string;
    run?: ScheduleRunHandler;
    logicalPath: string;
}
export interface ScheduleFile {
    logicalPath: string;
    slug: string;
    prefix?: string;
    exported?: unknown;
    markdown?: string;
}
export declare function readSchedules(agent: string, files: readonly ScheduleFile[], toolFiles: ReadonlySet<string>): {
    fixed: Map<string, FixedSchedule>;
    collections: Map<string, LoadedSchedules>;
    tools: (readonly [string, ToolDefinition])[];
    deferred: (readonly [string, ToolDefinition])[];
    deferredSets: {
        prefix: string;
        description?: string;
    }[];
};
