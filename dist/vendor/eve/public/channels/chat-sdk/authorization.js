// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/channels/chat-sdk/authorization.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { postedIn, signInChallengeText } from "../../../channel/sign-in.js";
import { createLogger, logError } from "../../../../../sandbox/shims/logging.js";
import { isNotImplemented } from "./notImplemented.js";
const log = createLogger("chat-sdk.authorization");
export function chatSdkSignIns(channel) {
    const { thread } = channel;
    if (!thread)
        return undefined;
    const post = async (markdown) => (await thread.post({ markdown })).id || undefined;
    return {
        private: thread.isDM,
        postChallenge: (signIn) => post(signInChallengeText(signIn)),
        async deliverPrivately(signIn) {
            const userId = signIn.principalId === undefined
                ? undefined
                : channel.state.usersByPrincipal?.[signIn.principalId];
            return (typeof userId === "string" && postPrivately(thread, userId, signInChallengeText(signIn)));
        },
        post,
        async edit(messageId, markdown) {
            try {
                await thread.adapter.editMessage(thread.id, messageId, { markdown });
            }
            catch (error) {
                if (!isNotImplemented(error))
                    throw error;
                channel.state.editSupported = false;
                await thread.post({ markdown });
            }
        },
        async typing(status) {
            try {
                await thread.startTyping(status);
            }
            catch (error) {
                if (!isNotImplemented(error))
                    throw error;
            }
        },
        posted: postedIn(channel.state, "pendingAuthMessageIds"),
    };
}
async function postPrivately(thread, userId, markdown) {
    try {
        return (await thread.postEphemeral(userId, { markdown }, { fallbackToDM: true })) !== null;
    }
    catch (error) {
        if (!isNotImplemented(error)) {
            logError(log, "failed to deliver sign-in privately", error, { threadId: thread.id });
        }
        return false;
    }
}
