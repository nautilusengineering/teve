import type { SessionStreamEvent } from "../protocol/session-event.js";
export declare function deliveryEvents(source: AsyncIterable<SessionStreamEvent>, deliveryId: string, signal?: AbortSignal, beforeAdmission?: (event: SessionStreamEvent) => void): AsyncGenerator<SessionStreamEvent>;
