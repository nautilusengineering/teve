import type { PublishedEvent } from "../types.js";
import type { SessionEvent } from "../vendor/eve/protocol/session-event.js";
export declare function taskFact(event: PublishedEvent, scope?: {
    turnId: string;
    taskId?: string;
}): SessionEvent | undefined;
