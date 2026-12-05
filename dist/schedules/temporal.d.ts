import type { ScheduleProvider } from "../vendor/eve/public/schedules/subscription.js";
/** Stores dynamic schedules in Temporal. Each firing starts a workflow on the worker's task queue. */
export declare function temporalScheduleProvider(): ScheduleProvider;
