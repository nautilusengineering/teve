import { isNotImplemented } from "./notImplemented.js";
export function canStreamEdits(streaming, state) {
    return streaming && state.editSupported !== false;
}
export function resetStream(state) {
    state.anchorMessageId = null;
    state.lastEditAtMs = null;
    state.streamPartId = null;
    state.streamText = null;
    state.shownText = null;
}
export async function ignoreNotImplemented(operation) {
    try {
        await operation();
    }
    catch (error) {
        if (!isNotImplemented(error))
            throw error;
    }
}
export async function editChatSdkMessage(input) {
    if (input.state.editSupported === false)
        return false;
    try {
        await input.thread.adapter.editMessage(input.thread.id, input.messageId, input.message);
        return true;
    }
    catch (error) {
        if (isNotImplemented(error)) {
            input.state.editSupported = false;
            if (input.rethrowNotImplemented === true)
                throw error;
            return false;
        }
        if (input.onError !== undefined) {
            input.onError(error);
            return false;
        }
        throw error;
    }
}
export async function applyStreamDelta(channel, data) {
    if (!channel.thread || !canStreamEdits(channel.streaming, channel.state))
        return;
    const streaming = channel.state.streamPartId === data.partId;
    if (data.kind === undefined ? !streaming : data.kind !== "text")
        return;
    const currentText = streaming ? channel.state.streamText : null;
    const message = (currentText ?? "") + data.delta;
    if (!message)
        return;
    channel.state.streamText = message;
    const anchor = channel.state.anchorMessageId;
    if (!anchor || !streaming) {
        const sent = await channel.thread.post({ markdown: message });
        channel.state.shownText = message;
        channel.state.anchorMessageId = sent.id;
        channel.state.streamPartId = data.partId;
        channel.state.lastEditAtMs = Date.now();
        return;
    }
    const lastEdit = channel.state.lastEditAtMs ?? 0;
    if (Date.now() - lastEdit < channel.streamingEditIntervalMs)
        return;
    const edited = await editChatSdkMessage({
        message: { markdown: message },
        messageId: anchor,
        state: channel.state,
        thread: channel.thread,
    });
    if (edited) {
        channel.state.shownText = message;
        channel.state.lastEditAtMs = Date.now();
    }
}
export async function finalizeStream(channel, message, postWhenNoAnchor) {
    const { anchorMessageId: anchor, shownText } = channel.state;
    resetStream(channel.state);
    const thread = channel.thread;
    if (!thread)
        return;
    if (!anchor) {
        if (postWhenNoAnchor)
            await thread.post({ markdown: message });
        return;
    }
    if (shownText === message)
        return;
    try {
        await thread.adapter.editMessage(thread.id, anchor, { markdown: message });
    }
    catch (error) {
        if (isNotImplemented(error))
            channel.state.editSupported = false;
        throw error;
    }
}
