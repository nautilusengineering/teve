// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/channel/prompt-queue.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { nextPrompt } from "../protocol/session-projection/public-view.js";
export function promptQueue(show) {
    return async (_line, { channel, view }) => {
        const first = nextPrompt(view);
        if (first === undefined) {
            delete channel.state.shownPromptId;
            return;
        }
        if (first.interactionId === channel.state.shownPromptId)
            return;
        if ((await show(channel, first)) === false)
            return;
        channel.state.shownPromptId = first.interactionId;
    };
}
