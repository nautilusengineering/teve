import type { Client } from "@temporalio/client";
import type { RequestHandler } from "../channels/server.js";
import type { AgentRegistry } from "../loader.js";
export declare const DEV_SCHEDULE_ROUTE = "POST /eve/v1/dev/schedules/:scheduleId";
/** Returns the local HTTP handler for manually triggering an agent's fixed schedules. */
export declare function createDevScheduleRoutes(options: {
    registry: AgentRegistry;
    client: Client;
    taskQueue?: string;
    agent: string;
}): RequestHandler;
