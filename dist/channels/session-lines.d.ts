import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import { type StreamItem } from "./deliver.js";
export type SessionLine = StoredLine<EveEvent, EveEvent>;
export declare const answerDeliveryId: (callId: string) => string;
export declare function sessionLineTranslator(sessionId: string, turns?: number): (item: StreamItem) => SessionLine | undefined;
