// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/context/session-schedule.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ContextReader } from "./key.js";
import type { SessionCapabilities } from "../shared/session-types.js";
import { ScheduleIdKey, ScheduleInstanceKey, OccurrenceIdKey } from "../../../sandbox/shims/context.js";

/** Framework-owned provenance for the scheduled work that started the current turn. */
export interface SessionSchedule {
  readonly definition: string;
  readonly instance?: string;
  readonly occurrenceId?: string;
}

export function readSerializedSessionSchedule(
  values: Readonly<Record<string, unknown>>,
): SessionSchedule | undefined {
  const definition = values[ScheduleIdKey.name];
  if (typeof definition !== "string") return undefined;
  const instance = values[ScheduleInstanceKey.name];
  const occurrenceId = values[OccurrenceIdKey.name];
  return {
    definition,
    instance: typeof instance === "string" ? instance : undefined,
    occurrenceId: typeof occurrenceId === "string" ? occurrenceId : undefined,
  };
}

export function readSessionSchedule(
  context: Pick<ContextReader, "get">,
): SessionSchedule | undefined {
  const definition = context.get(ScheduleIdKey);
  if (definition === undefined) return undefined;
  return {
    definition,
    instance: context.get(ScheduleInstanceKey),
    occurrenceId: context.get(OccurrenceIdKey),
  };
}

export function isUnattendedTurn(schedule: SessionSchedule | undefined): boolean {
  return schedule?.instance !== undefined;
}

export function turnCapabilities(
  capabilities: SessionCapabilities | undefined,
  schedule: SessionSchedule | undefined,
): SessionCapabilities {
  return {
    ...capabilities,
    requestInput: capabilities?.requestInput === true && !isUnattendedTurn(schedule),
  };
}
