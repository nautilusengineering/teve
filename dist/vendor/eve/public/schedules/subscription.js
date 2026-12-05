import { SCHEDULE_COLLECTION_DEFINITION_BRAND } from "../../shared/schedule-collection-definition.js";
import { vercelScheduleProvider } from "../../../../schedules/shims/eve.js";
export function defineDynamicSchedules(definition) {
    Object.assign(definition, {
        provider: definition.provider ?? vercelScheduleProvider(),
        tool: definition.tool ?? true,
        [SCHEDULE_COLLECTION_DEFINITION_BRAND]: true,
    });
    return definition;
}
