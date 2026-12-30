// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/reply-turn.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { TurnStarted } from "../protocol/session-events/families/turn.js";
import { delivery } from "../protocol/session-projection/public-view.js";
import type { SessionView } from "../protocol/session-projection/session-view.js";

export function startsReplyTurn(event: TurnStarted, view: SessionView): boolean {
  const { cause } = event.data;
  return "deliveryId" in cause && delivery(view, cause.deliveryId)?.reply === true;
}
