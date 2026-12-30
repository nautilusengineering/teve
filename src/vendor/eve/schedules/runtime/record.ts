// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/schedules/runtime/record.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ScheduleRecord } from "../subscription.js";

export function scheduleDisplayName(name: string): string {
  return name.replace(
    /--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    "",
  );
}

export function projectScheduleRecord(record: ScheduleRecord): ScheduleRecord {
  return { ...record, displayName: scheduleDisplayName(record.name) };
}
