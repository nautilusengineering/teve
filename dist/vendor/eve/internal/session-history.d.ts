import type { ImportedMessage } from "../protocol/session-events/families/delivery.js";
import { type SessionHistoryMessage } from "../shared/session-history.js";
export declare function validateSessionHistory(history: unknown): readonly SessionHistoryMessage[] | undefined;
export declare function toImportedHistoryMessages(history: readonly SessionHistoryMessage[]): readonly ImportedMessage[];
