import { type Client } from "@temporalio/client";
import { type MessageInput } from "../types.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import { type AttachSessionFn, type ChannelResolveSession, type RouteSessionCreator } from "./shims/channel.js";
export interface SessionHost {
    client: Client;
    agent: string;
    channel: string;
    taskQueue: string;
    allowClientTools?: boolean;
    claudeCode?: boolean;
    protectedInteractions?: boolean;
    runtimeInteractions?: boolean;
    beforeSessionStart?: (sessionId: string) => Promise<void>;
}
export declare const withSessionHost: <T>(host: SessionHost, route: () => T) => T;
export declare function currentSessionHost(): SessionHost;
/** Restrict a caller-supplied session ID to this channel before attaching a workflow handle. */
export declare const isOwnSession: (host: Pick<SessionHost, "channel">, sessionId: string) => boolean;
export declare function messageParts(message: MessageContent, host: Pick<SessionHost, "agent" | "channel">): Pick<MessageInput, "text" | "files">;
export interface SessionOperations {
    attachSession: AttachSessionFn;
    resolveSession: ChannelResolveSession;
    createSession: RouteSessionCreator;
    workflowIdOf(sessionId: string): string;
}
export declare function sessionOperations(host: SessionHost): SessionOperations;
