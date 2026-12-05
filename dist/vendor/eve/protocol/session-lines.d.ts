import type { StoredLine } from "./session-events/envelope.js";
import type { SessionEvent, SessionStreamEvent } from "./session-event.js";
export declare function isKnownRecordType(type: unknown): boolean;
export declare function linesOf(events: readonly SessionEvent[], at: string): StoredLine<SessionEvent, SessionEvent>[];
export declare function eventsOfLine(line: StoredLine, position: number, progressAt: string): SessionStreamEvent[];
export declare function createEventReader(progressAt?: string): {
    read(line: StoredLine, position: number): SessionStreamEvent[];
};
