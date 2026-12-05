import { type Client } from "@temporalio/client";
import type { AgentRegistry } from "../loader.js";
export declare const fixedScheduleId: (agent: string, schedule: string) => string;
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
export declare function syncSchedules(options: SyncSchedulesOptions): Promise<SyncedSchedules>;
