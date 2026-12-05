// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/channel-delivery.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SessionAuthContext } from "../../../channels/shims/channel.js";
import type { Answer } from "./input.js";
import type { JsonObject } from "./json.js";
import type { MessageContent } from "./message-content.js";

/** One inbound delivery passed to a channel's `deliver` hook. */
export interface ChannelDelivery<TState = undefined> {
  /** Authenticated sender of this delivery, when supplied by the channel or caller. */
  readonly auth?: SessionAuthContext | null;
  readonly message?: MessageContent;
  readonly answers?: readonly Answer[];
  /** Context persisted in history before this delivery's message. */
  readonly context?: readonly string[];
  /** JSON schema the turn's result must match. */
  readonly outputSchema?: JsonObject;
  /**
   * What the person typed or said, when `message` wraps it for the model, such as with a speaker
   * prefix. A pending question or approval resolves against this text instead of `message`. The
   * model still reads `message`.
   */
  readonly answerText?: string;
  /** Per-delivery state; the hook chooses what to merge into durable channel state. */
  readonly state?: Partial<TState>;
}

/**
 * What a `deliver` hook may return. Channel state changes go through `channel.state`. A
 * replacement without `answerText` keeps the delivery's.
 */
export type ChannelDeliveryReplacement = Omit<ChannelDelivery, "auth" | "state">;
