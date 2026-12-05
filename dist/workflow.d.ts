import { type FixedScheduleInput, type ScheduleOccurrenceInput, type SessionInput } from "./types.js";
export declare const subscriptionRoute: (input: import("./subscriptions/types.js").SubscriptionRouteInput) => Promise<void>;
export declare function agentSession(input: SessionInput): Promise<void>;
export declare function closeDelegatedArtifacts(workflowId: string, firstRunId: string, expiresAt: number): Promise<void>;
export declare function scheduleOccurrence(input: ScheduleOccurrenceInput): Promise<void>;
export declare function fixedSchedule(input: FixedScheduleInput): Promise<void>;
