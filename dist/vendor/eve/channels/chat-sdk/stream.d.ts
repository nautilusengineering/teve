import type { AdapterPostableMessage } from "chat";
export interface ChatSdkStreamState {
    /** @internal Message id of the in-flight streamed assistant post (edit fallback). */
    anchorMessageId?: string | null;
    /** @internal Text streamed for the anchor so far, including deltas no throttled edit has shown yet. */
    streamText?: string | null;
    /** @internal Text the anchor showed after its last successful post or edit. */
    shownText?: string | null;
    /**
     * Whether `adapter.editMessage` works for this session. Set to `false` once
     * an edit throws {@link isNotImplemented}, which disables streaming edits for
     * the rest of the session.
     * @internal
     */
    editSupported?: boolean;
    /** @internal Epoch ms of the last streaming edit, used to throttle edits. */
    lastEditAtMs?: number | null;
    /** @internal Id of the content part streaming into the anchor. */
    streamPartId?: string | null;
}
export interface ChatSdkStreamThread {
    readonly adapter: {
        editMessage(threadId: string, messageId: string, message: AdapterPostableMessage): Promise<unknown>;
    };
    readonly id: string;
    post(message: {
        readonly markdown: string;
    }): Promise<{
        readonly id: string;
    }>;
}
export interface ChatSdkStreamChannel {
    readonly state: ChatSdkStreamState;
    readonly streaming: boolean;
    readonly streamingEditIntervalMs: number;
    readonly thread: ChatSdkStreamThread | null;
}
export declare function canStreamEdits(streaming: boolean, state: ChatSdkStreamState): boolean;
export declare function resetStream(state: ChatSdkStreamState): void;
export declare function ignoreNotImplemented(operation: () => Promise<unknown>): Promise<void>;
export declare function editChatSdkMessage(input: {
    readonly message: AdapterPostableMessage;
    readonly messageId: string;
    readonly onError?: (error: unknown) => void;
    readonly rethrowNotImplemented?: boolean;
    readonly state: ChatSdkStreamState;
    readonly thread: Pick<ChatSdkStreamThread, "adapter" | "id">;
}): Promise<boolean>;
export declare function applyStreamDelta(channel: ChatSdkStreamChannel, data: {
    readonly delta: string;
    readonly kind?: string;
    readonly partId: string;
}): Promise<void>;
export declare function finalizeStream(channel: ChatSdkStreamChannel, message: string, postWhenNoAnchor: boolean): Promise<void>;
