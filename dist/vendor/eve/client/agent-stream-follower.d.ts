import type { ClientAgentSession } from "./agent-session.js";
import type { ChildSessionReader, SessionReader, SubagentReadable } from "../shared/session.js";
import { Conversation } from "./conversation.js";
import type { FollowAgents } from "./conversation-state.js";
type FollowableReader = (SessionReader & Partial<SubagentReadable>) | ChildSessionReader | ClientAgentSession;
export declare class AgentStreamFollower {
    #private;
    constructor(options: {
        session: FollowableReader;
        conversation: Conversation;
        policy: FollowAgents;
        onChange: () => void;
    });
    start(): void;
    reconcile(): void;
    abortAll(): void;
}
export {};
