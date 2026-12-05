// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/authoring.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { FactType, ProgressType } from "./catalog.js";

export const authoringEventTypes = [
  "session.started",
  "session.ended",
  "delivery.admitted",
  "delivery.consumed",
  "delivery.settled",
  "turn.started",
  "turn.paused",
  "turn.settled",
  "model.requested",
  "model.started",
  "model.retried",
  "model.settled",
  "content.delta",
  "content.completed",
  "call.input",
  "call.requested",
  "call.started",
  "call.progress",
  "call.settled",
  "usage.recorded",
  "context.started",
  "context.settled",
  "interaction.opened",
  "interaction.settled",
  "response.submitted",
  "response.admitted",
  "response.settled",
  "child.opened",
  "task.ended",
  "task.started",
] as const satisfies readonly (FactType | ProgressType)[];

export type AuthoringEventType = (typeof authoringEventTypes)[number];
