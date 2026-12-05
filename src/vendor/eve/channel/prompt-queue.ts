// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/channel/prompt-queue.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { nextPrompt } from "../protocol/session-projection/public-view.js";
import type { SessionView } from "../protocol/session-projection/session-view.js";
import type { Interaction } from "./interaction-prompts.js";

/**
 * Channel state for showing a session's open requests one at a time. A typed
 * reply answers the first open request, so a channel that can only show text
 * shows that one and holds the rest until it is answered.
 */
export interface PromptQueueState {
  /** @internal The request the channel last showed, which a typed reply answers. */
  shownPromptId?: string;
}

export function promptQueue<TChannel extends { state: PromptQueueState }>(
  show: (channel: TChannel, request: Interaction) => Promise<boolean | void>,
) {
  return async (
    _line: unknown,
    { channel, view }: { readonly channel: TChannel; readonly view: SessionView },
  ): Promise<void> => {
    const first = nextPrompt(view);
    if (first === undefined) {
      delete channel.state.shownPromptId;
      return;
    }
    if (first.interactionId === channel.state.shownPromptId) return;
    if ((await show(channel, first)) === false) return;
    channel.state.shownPromptId = first.interactionId;
  };
}
