import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import { type StreamItem } from "./deliver.js";
export type SessionLine = StoredLine<EveEvent, EveEvent>;
export declare const answerDeliveryId: (callId: string) => string;
export interface SessionLineOptions {
    /** Emit model run lifecycle, reasoning, usage, structured results, and interrupted partial content. */
    readonly modelEvents?: true;
}
export declare function sessionLineTranslator(sessionId: string, turns?: number, options?: SessionLineOptions): (item: StreamItem) => SessionLine | undefined;
