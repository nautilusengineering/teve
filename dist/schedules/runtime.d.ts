import { type Client } from "@temporalio/client";
import { type ChannelFrom, type SessionAuthContext } from "../channels/shims/channel.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
import { ContextContainer } from "../sandbox/shims/context.js";
import { type ScheduleOccurrenceRef, type SessionSchedule, type TurnRef } from "../types.js";
import { type ScheduleHost } from "./shims/eve.js";
export declare class PermanentScheduleError extends Error {
    readonly name = "PermanentScheduleError";
}
export declare function setScheduleCaller(container: ContextContainer, call: {
    host: ScheduleHost;
    sessionId: string;
    turn: TurnRef | undefined;
    auth: SessionAuthContext | null;
    initiator: SessionAuthContext | null;
    steeredBy?: readonly SessionAuthContext[];
    steeredByUnidentified?: true;
}): void;
export interface OccurrenceInput {
    collection: string;
    namespace: string;
    payload: unknown;
    occurrence: ScheduleOccurrenceRef;
}
export interface OccurrenceHost {
    host: ScheduleHost;
    agent: LoadedAgent;
    from(channel: string, schedule?: SessionSchedule): ChannelFrom<any>;
}
export declare function occurrenceHost(worker: {
    registry: AgentRegistry;
    client: Client;
    taskQueue: string;
}, agent: string): OccurrenceHost;
export declare function dispatchOccurrence(at: OccurrenceHost, input: OccurrenceInput): Promise<string[]>;
export interface FixedScheduleRun {
    schedule: string;
    executionId: string;
    scheduledAt: string;
}
/**
 * Adapted from ScheduleDispatcher.trigger in channel/schedule.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export declare function dispatchFixedSchedule(at: OccurrenceHost, run: FixedScheduleRun): Promise<string[]>;
export declare function reportOccurrenceFailure(agent: LoadedAgent, input: Pick<OccurrenceInput, "collection" | "occurrence" | "payload"> & {
    reason: string;
}): Promise<void>;
