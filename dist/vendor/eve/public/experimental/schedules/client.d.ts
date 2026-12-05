import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { DefinedDynamicSchedules, ScheduleClient } from "../../schedules/subscription.js";
import { type ScheduleCollectionClient } from "../../../runtime/schedules/collection-client.js";
/**
 * Binds a dynamic schedules definition to a client whose scope is authorized on every operation.
 * A definition with named `scopes` takes the one to act in as `options.scope`.
 */
export declare function schedules<TPayload, TPrepared = TPayload>(collection: DefinedDynamicSchedules<TPayload, StandardSchemaV1<unknown, TPayload>, TPrepared>, options?: {
    readonly scope?: string;
}): Promise<ScheduleClient<TPayload>>;
export declare function bindScheduleCollection<TPayload, TPrepared = TPayload>(collection: DefinedDynamicSchedules<TPayload, StandardSchemaV1<unknown, TPayload>, TPrepared>): Promise<ScheduleCollectionClient<TPayload, TPrepared>>;
