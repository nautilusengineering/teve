import { logError } from "../../../../sandbox/shims/logging.js";
import { recordChannelDeliveryFailure } from "../../../../channels/shims/chat-sdk.js";
export async function reportUndeliveredReply(surface, turnId, error) {
    const errorId = logError(surface.log, `final reply was not delivered to ${surface.name}`, error, {
        turnId,
    });
    recordChannelDeliveryFailure("reply_undelivered", errorId);
    surface.state.undeliveredReplyErrorId = errorId;
    try {
        await surface.post(`I finished, but couldn't deliver my answer in ${surface.name} (error id \`${errorId}\`). Please ask me to resend it.`);
    }
    catch (noticeError) {
        logError(surface.log, "undelivered reply notice failed", noticeError, { errorId, turnId });
    }
}
export function withUndeliveredReplyNote(state, payload, surfaceName) {
    const errorId = state.undeliveredReplyErrorId;
    if (!errorId || payload.message === undefined)
        return payload;
    state.undeliveredReplyErrorId = null;
    const note = [
        `Your previous reply was not delivered to ${surfaceName} (error id ${errorId}).`,
        "The user has not seen it. Do not assume they read it; send the answer again if they ask for it.",
    ].join(" ");
    return { ...payload, context: [note, ...(payload.context ?? [])] };
}
