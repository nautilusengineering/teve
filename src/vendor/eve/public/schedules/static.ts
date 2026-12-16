// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/public/schedules/static.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  defineSchedule,
  type ScheduleDefinition,
  type ScheduleHandlerArgs,
  type ScheduleRunHandler,
  type ScheduleToFn,
  type TypedReceiveTarget,
} from "../../../../schedules/shims/eve.js";
export { isScheduleAuth } from "../../channel/schedule-auth.js";
