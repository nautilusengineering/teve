import type { DynamicSchedulesDefinition, ScheduleNamedScope } from "../../public/schedules/subscription.js";
type AnyDefinition = DynamicSchedulesDefinition<any, any, any>;
export declare function namedScopeCollectionName(definitionName: string, scopeName: string, scope: ScheduleNamedScope<any, any>): string;
export declare function namedScopeDefinition(definition: AnyDefinition, scopeName: string): AnyDefinition;
export {};
