// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/schedules/provider-types.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ScheduleOccurrence } from "./subscription.js";

/**
 * An occurrence a schedule provider hands back to eve to run, with the schedule's stored payload.
 */
export interface ScheduleDelivery<TPayload = unknown> {
  readonly payload: TPayload;
  readonly occurrence: ScheduleOccurrence;
}

/**
 * Where a schedule's occurrences go: a stable `key` identifying the application, and a
 * `deliver` function a provider can call to run an occurrence in process.
 */
export interface ScheduleDeliveryTarget {
  readonly key: string;
  readonly deliver?: (delivery: ScheduleDelivery<any>) => Promise<void>;
}

/**
 * What each schedule provider operation receives. Partition storage by `collection` and
 * `namespace`, and treat `operationId` as an idempotency key, since eve may retry an operation.
 */
export interface ScheduleProviderContext {
  readonly abortSignal: AbortSignal;
  readonly collection: string;
  readonly namespace: string;
  readonly operationId: string;
  readonly target: ScheduleDeliveryTarget;
}
