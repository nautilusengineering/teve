import type { DynamicChannel } from "../define.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { Cause, StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import type { SessionView as Tables } from "../vendor/eve/protocol/session-projection/tables.js";
import type { Answer } from "../vendor/eve/shared/input.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import type { ChannelDefinition, SessionAuthContext } from "./shims/channel.js";
export interface ChannelRecord {
    name: string;
    state?: unknown;
    tables?: unknown;
    requestInput?: true;
    offset: number;
    auth?: SessionAuthContext | null;
}
export interface ChannelInput {
    name: string;
    state?: unknown;
    auth?: SessionAuthContext | null;
}
export interface StreamItem {
    topic: string;
    data: unknown;
    offset: number;
}
export interface SegmentInput {
    sessionId: string;
    channel: ChannelRecord;
    turnId: string;
    /**
     * The IDs of the messages that start the turn. The reader skips to the
     * first of them. Absent after a question, where the read starts at the exact place.
     */
    begins?: string[];
    reply?: {
        initiator: SessionAuthContext | null;
    };
}
export type SegmentResult = Pick<ChannelRecord, "state" | "tables" | "offset">;
export type SegmentCheckpoint = SegmentResult & {
    begun: boolean;
};
export declare const textOf: (message: MessageContent | undefined) => string;
/** eve's tables use objects with no prototype. JSON gives them one back, so this takes it away again. */
export declare function restoreTables(saved: unknown): Tables;
type AnyDefinition = ChannelDefinition<any, any>;
export declare function projectDynamicChannel(definition: AnyDefinition | undefined, channel: Pick<ChannelRecord, "name" | "state"> | undefined, scheduled: boolean): DynamicChannel;
export declare function receiveDelivery(definition: AnyDefinition, input: {
    sessionId: string;
    turnId: string;
    channel: ChannelRecord;
    delivery: {
        message?: string;
        answers?: readonly Answer[];
        state?: unknown;
    };
    auth: SessionAuthContext | null;
}): Promise<{
    state: unknown;
    message?: string;
    requestInput?: true;
}>;
export interface TranslatorOptions {
    /** Emit model run lifecycle, reasoning, usage, structured results, and interrupted partial content. */
    readonly modelEvents?: true;
    readonly deliverSessionFailure?: true;
    readonly model?: string;
    readonly cancelCause?: (eventId: string | undefined) => Cause | undefined;
}
export declare function translator(input: SegmentInput, tables: Tables, options?: TranslatorOptions): {
    lines: (item: StreamItem) => {
        lines: StoredLine<EveEvent, EveEvent>[];
        ends: boolean;
    };
};
export declare function sessionEvents(input: SegmentInput, items: AsyncIterable<StreamItem>): AsyncGenerator<EveEvent>;
export declare function deliverSegment(definition: AnyDefinition, input: SegmentInput, items: AsyncIterable<StreamItem>, checkpoint?: (reached: SegmentCheckpoint, streaming: boolean) => void | Promise<void>): Promise<SegmentResult>;
export {};
