import { type Client } from "@temporalio/client";
import { type MessageInput } from "../types.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import type { ForwardedSessionPrincipal } from "./forwarded-principal.js";
import { type AttachSessionFn, type ChannelResolveSession, type RouteSessionCreator, type Session, type SessionAuthContext } from "./shims/channel.js";
export interface SessionHost {
    client: Client;
    agent: string;
    channel: string;
    taskQueue: string;
    allowClientTools?: boolean;
    claudeCode?: boolean;
    protectedInteractions?: boolean;
    runtimeInteractions?: boolean;
    beforeSessionStart?: (sessionId: string, forwardedPrincipal?: ForwardedSessionPrincipal) => Promise<void>;
    canAccessSession?: (sessionId: string, caller: SessionAuthContext) => Promise<boolean>;
    canReuseSession?: (sessionId: string) => Promise<boolean>;
}
export declare const withSessionHost: <T>(host: SessionHost, route: () => T) => T;
export declare function currentSessionHost(): SessionHost;
export declare const operationSessionToken: (caller: SessionAuthContext, operationId: string, forwarded?: readonly SessionAuthContext[], durable?: boolean) => string;
export declare const operationDeliveryId: (sessionId: string) => string;
export declare function isChannelSessionId(host: Pick<SessionHost, "channel">, sessionId: string): boolean;
/** Restrict a caller-supplied session ID to this channel before attaching a workflow handle. */
export declare function isOwnSession(host: Pick<SessionHost, "channel">, sessionId: string, caller: SessionAuthContext): boolean;
type ForwardedSessionMembers = {
    transport: string;
    users: string[];
};
export declare function forwardedMemberKey(auth: SessionAuthContext): string;
export declare function messageParts(message: MessageContent, host: Pick<SessionHost, "agent" | "channel">): Pick<MessageInput, "text" | "files">;
export interface SessionOperations {
    attachSession: AttachSessionFn;
    resolveSession: ChannelResolveSession;
    resolveOperationSession(token: string, includeClosed: boolean): Promise<Session | undefined>;
    forwardedMembers(sessionId: string): Promise<ForwardedSessionMembers | undefined>;
    createSession: RouteSessionCreator;
    workflowIdOf(sessionId: string): string;
}
export declare function sessionOperations(host: SessionHost): SessionOperations;
export {};
