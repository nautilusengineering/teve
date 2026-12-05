// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/channel/inactive-prompt.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isUnanswerableResponseError } from "../../../channels/shims/channel.js";
export const INACTIVE_REQUEST_NOTICE = "This request is no longer active. Send a new message to start again.";
export const INACTIVE_PROMPT_LABEL = "No longer active";
export async function respondOrRetireInactivePrompt(respond, retirement, log) {
    try {
        await respond();
        return { outcome: "delivered" };
    }
    catch (error) {
        if (!isUnanswerableResponseError(error)) {
            log.error("input response delivery failed", { error });
            return { outcome: "failed", error };
        }
        log.warn("input response reached no active session", { error });
    }
    return {
        outcome: "inactive",
        retirement: retirement
            .retirePrompt(INACTIVE_PROMPT_LABEL)
            .catch((error) => log.error("inactive prompt edit failed", { error })),
    };
}
