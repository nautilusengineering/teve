import type { ToolDefinition } from "../define.js";
import type { DynamicSchedulesDefinition } from "../vendor/eve/public/schedules/subscription.js";
export interface ScheduleToolsMember {
    readonly definition: DynamicSchedulesDefinition<any, any, any>;
    readonly collection: string;
    readonly scope?: string;
    readonly description?: string;
}
type Tools = Record<string, ToolDefinition>;
export declare function scheduleCollectionTools(definition: DynamicSchedulesDefinition<any, any, any>, collection: string): Tools;
export declare function scheduleScopesTools(scopes: readonly (ScheduleToolsMember & {
    readonly scope: string;
})[], slug: string): Tools;
export {};
