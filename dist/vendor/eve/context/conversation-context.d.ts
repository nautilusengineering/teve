import type { InstrumentationChannelKind } from "../shared/instrumentation-channel.js";
import { ContextKey } from "./key.js";
import { type ChannelAudience } from "../shared/channel-audience.js";
import type { ForwardedTraceAssertion } from "../shared/trace-policy.js";
/** Where the agent is running: local development, a preview deployment, or production. */
export type ConversationEnvironment = "development" | "preview" | "production";
/**
 * What kind of place a {@link ConversationSpace} is. `direct` is a one-to-one
 * conversation between one person and the agent. `shared` is any place with
 * more people, such as a Slack channel or a group chat.
 */
export type ConversationSpaceType = "direct" | "shared";
export declare const CONVERSATION_SPACE_TYPES: readonly ["direct", "shared"];
/**
 * Who can find and join a {@link ConversationSpace}. `public` is open to anyone
 * in its workspace, such as a public Slack channel. `private` is limited to its
 * members, such as a DM, a group DM, or a private channel.
 */
export type ConversationSpaceVisibility = "public" | "private";
/**
 * The place on a chat platform where a conversation happens, such as a Slack
 * channel, a Discord channel, or a Teams chat. Every session in that place
 * reports the same space, so code can share data per place instead of per
 * session or per caller.
 */
export interface ConversationSpace {
    /**
     * Stable ID of the place, namespaced by platform and workspace so it is
     * unique across channels, such as `slack:T0123:C0456`.
     */
    readonly id: string;
    readonly type: ConversationSpaceType;
    /**
     * Who can find and join the space. Absent when the channel can't tell, so
     * code that needs it must treat a missing value as unknown, not as public.
     * Unlike `audience`, which classifies the conversation for trace capture and
     * reads `private` when unsure, this reports only what the platform says.
     */
    readonly visibility?: ConversationSpaceVisibility;
    /**
     * Stable ID of the workspace, server, or tenant that contains the space,
     * such as `slack:T0123`. Absent when the platform has none.
     */
    readonly workspaceId?: string;
}
/**
 * What eve knows about where a conversation happens, fixed when the session
 * is created. A local subagent inherits its parent's.
 */
export interface ConversationContext {
    /** The eve channel that created the session. */
    readonly channel: {
        readonly kind: InstrumentationChannelKind;
        readonly name?: string;
    };
    /** Who can observe the conversation, for trace capture. Not an access control. */
    readonly audience: ChannelAudience;
    readonly environment: ConversationEnvironment;
    readonly principalType: string;
    /** Where the conversation happens. Absent when the channel doesn't report one. */
    readonly space?: ConversationSpace;
}
/**
 * The caller an audience classifier sees: `anonymous`, or an authenticated principal with its
 * kind, authenticator, and attributes.
 */
export type AudienceCaller = {
    readonly type: "anonymous";
} | {
    readonly type: "principal";
    readonly principal: {
        readonly kind: string;
        readonly authenticator: string;
        readonly attributes: Readonly<Record<string, string | readonly string[]>>;
    };
};
/** Privacy-limited input for conversation audience classification. */
export interface AudienceContext<TState> {
    readonly state: TState;
    readonly caller: AudienceCaller;
    readonly channel: ConversationContext["channel"];
    readonly environment: ConversationEnvironment;
}
/** Input for a channel's conversation space projection. */
export interface ConversationSpaceContext<TState> {
    readonly state: TState;
}
export declare function normalizeConversationSpace(value: unknown): ConversationSpace | undefined;
export declare const UNKNOWN_CONVERSATION_CONTEXT: ConversationContext;
interface ConversationContextFallback {
    readonly channelKind?: string;
    readonly environment: ConversationEnvironment;
    readonly forwardedTracePolicy?: ForwardedTraceAssertion;
    readonly principalType?: string;
}
export declare function resolveConversationContext(stored: ConversationContext | undefined, fallback: ConversationContextFallback, options?: {
    readonly forwardedOverridesStored?: boolean;
}): ConversationContext;
export declare const ConversationContextKey: ContextKey<ConversationContext>;
export declare function normalizeConversationContext(value: unknown): ConversationContext | undefined;
export {};
