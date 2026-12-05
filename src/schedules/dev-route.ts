// Adapted from internal/nitro/routes/dev-schedule-dispatch.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { randomUUID } from "node:crypto";
import type { Client } from "@temporalio/client";
import type { RequestHandler } from "../channels/server.js";
import type { AgentRegistry } from "../loader.js";
import { DEFAULT_TASK_QUEUE } from "../types.js";
import { EVE_DEV_DISPATCH_SCHEDULE_ROUTE_PATTERN } from "../vendor/eve/protocol/routes.js";
import { dispatchFixedSchedule, occurrenceHost } from "./runtime.js";

export const DEV_SCHEDULE_ROUTE = `POST ${EVE_DEV_DISPATCH_SCHEDULE_ROUTE_PATTERN}`;

const PATH = new RegExp(`^${EVE_DEV_DISPATCH_SCHEDULE_ROUTE_PATTERN.replace(":scheduleId", "([^/]+)")}/?$`);

/** Returns the local HTTP handler for manually triggering an agent's fixed schedules. */
export function createDevScheduleRoutes(options: {
  registry: AgentRegistry;
  client: Client;
  taskQueue?: string;
  agent: string;
}): RequestHandler {
  const { registry, client, agent } = options;
  const worker = { registry, client, taskQueue: options.taskQueue ?? DEFAULT_TASK_QUEUE };
  return async (request) => {
    const encoded = PATH.exec(new URL(request.url).pathname)?.[1];
    if (request.method !== "POST" || encoded === undefined) return undefined;
    let scheduleId: string;
    try {
      scheduleId = decodeURIComponent(encoded);
    } catch {
      return Response.json({ error: "Schedule id is not a valid URI component." }, { status: 400 });
    }
    const available = [...registry.get(agent).fixedSchedules.keys()];
    if (!available.includes(scheduleId)) {
      const hint =
        available.length === 0
          ? "No schedules are defined in this agent."
          : `Available schedules: ${available.map((id) => `"${id}"`).join(", ")}.`;
      return Response.json(
        { error: `Unknown schedule "${scheduleId}". ${hint}`, availableScheduleIds: available },
        { status: 404 }
      );
    }
    const sessionIds = await dispatchFixedSchedule(occurrenceHost(worker, agent), {
      schedule: scheduleId,
      executionId: `teve-cron-dev:${agent}:${scheduleId}:${randomUUID()}`,
      scheduledAt: new Date().toISOString(),
    });
    return Response.json({ scheduleId, sessionIds });
  };
}
