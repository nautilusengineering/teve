import type { ClientSession } from "./session.js";
import { Conversation } from "./conversation.js";
import type { FollowAgents } from "./conversation-state.js";
export declare class AgentStreamFollower {
    #private;
    constructor(options: {
        session: ClientSession;
        conversation: Conversation;
        policy: FollowAgents;
        onChange: () => void;
    });
    start(): void;
    reconcile(): void;
    abortAll(): void;
}
