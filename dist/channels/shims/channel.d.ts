import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import type { ToolSchemaSource } from "../../sandbox/shims/tools.js";
import type { ActiveTurnSnapshot } from "../../active-turn.js";
import type { MessageInput } from "../../types.js";
import type { SessionEvent } from "../../vendor/eve/protocol/session-event.js";
import type { AuthoringEventType } from "../../vendor/eve/protocol/session-events/authoring.js";
import type { CommitLine, FactPosition } from "../../vendor/eve/protocol/session-events/envelope.js";
import type { SessionView } from "../../vendor/eve/protocol/session-projection/session-view.js";
import type { ChannelDelivery, ChannelDeliveryReplacement } from "../../vendor/eve/shared/channel-delivery.js";
import type { Delivery } from "../../vendor/eve/shared/delivery.js";
import { EveError } from "../../vendor/eve/shared/eve-error.js";
import type { Answer, StrictAnswers } from "../../vendor/eve/shared/input.js";
import type { JsonObject, JsonValue } from "../../vendor/eve/shared/json.js";
import type { SessionHistoryMessage } from "../../vendor/eve/shared/session-history.js";
import type { MessageContent } from "../../vendor/eve/shared/message-content.js";
import type { ForwardedSessionPrincipal } from "../forwarded-principal.js";
export type { ChannelDelivery, Delivery };
export type TurnPolicy = "steer" | "queue";
export type TurnMode = TurnPolicy;
export interface SessionAuthContext {
    readonly attributes: Readonly<Record<string, string | readonly string[]>>;
    readonly authenticator: string;
    readonly issuer?: string;
    readonly principalId: string;
    readonly principalType: string;
    readonly subject?: string;
}
/** One occurrence of a channel event. Redelivery uses the same ID. */
export interface ChannelOccurrence {
    readonly id: string;
    readonly data: JsonObject;
}
export interface ChannelEvent extends ChannelOccurrence {
    readonly name: string;
}
export interface ChannelSubscription {
    readonly id: string;
    readonly channelName: string;
    readonly event: string;
    readonly input: JsonObject;
}
export interface ChannelSubscriber {
    readonly auth: SessionAuthContext | null;
    readonly sessionId: string;
}
/** A message for the subscribed session, or null to filter the occurrence. */
export type ChannelEventDecision = string | null;
export interface ChannelSubscriptionRequest {
    readonly channelName: string;
    readonly event: string;
    readonly input: JsonObject;
}
export interface ChannelSubscriptionGrant {
    readonly input: JsonObject;
}
/** Throw to deny the watch. Return a grant to replace its scope with narrower input. */
export type ChannelOnSubscribe = (request: ChannelSubscriber & {
    readonly subscription: ChannelSubscriptionRequest;
}) => ChannelSubscriptionGrant | void | Promise<ChannelSubscriptionGrant | void>;
export type ChannelOnEvent = (delivery: ChannelSubscriber & {
    readonly event: ChannelEvent;
    readonly subscription: ChannelSubscription;
}) => ChannelEventDecision | Promise<ChannelEventDecision>;
export interface ChannelEventDefinition {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: (StandardSchemaV1 & StandardJSONSchemaV1) | ToolSchemaSource;
}
export type ChannelEventCatalog = readonly ChannelEventDefinition[] | (() => readonly ChannelEventDefinition[] | Promise<readonly ChannelEventDefinition[]>);
export interface ChannelSubscriptionsDefinition {
    readonly catalog: ChannelEventCatalog;
    readonly onSubscribe?: ChannelOnSubscribe;
    readonly onEvent: ChannelOnEvent;
}
/** Resolves to whether the occurrence matched at least one watch when it was first accepted. */
export type EmitChannelEventFn = (event: string, input: JsonObject, occurrence: ChannelOccurrence) => Promise<boolean>;
export interface ChannelSendOptions<TState = undefined> {
    readonly auth?: SessionAuthContext | null;
    readonly idempotencyKey?: string;
    readonly context?: readonly string[];
    readonly ephemeralContext?: readonly string[];
    readonly turnPolicy?: ChannelTurnPolicy;
    readonly metadata?: JsonObject;
    readonly answerText?: string;
    readonly state?: Partial<TState>;
    readonly history?: readonly SessionHistoryMessage[];
    readonly outputSchema?: JsonObject;
    readonly title?: string;
}
export type ChannelTurnPolicy = TurnPolicy | {
    readonly mode: "queue";
} | {
    readonly mode: "steer";
    readonly principal?: "match" | "retain";
};
export declare function turnPolicyInput(policy: ChannelTurnPolicy | undefined): Pick<MessageInput, "turnPolicy" | "retainTurnCaller">;
export type ChannelHandoffOptions = Pick<ChannelSendOptions, "context" | "history" | "idempotencyKey" | "metadata" | "outputSchema" | "title" | "turnPolicy"> & {
    readonly auth: SessionAuthContext | null;
};
export type ChannelTo = <TChannel extends Channel<any, any, any, any>>(channel: TChannel, target: InferReceiveTarget<TChannel>) => {
    send(message: MessageContent, options: ChannelHandoffOptions): Promise<TChannel extends Channel<any, any, any, infer D> ? D : Delivery>;
};
export interface ChannelRespondOptions<TState = undefined> {
    readonly auth: SessionAuthContext | null;
    readonly idempotencyKey?: string;
    readonly context?: readonly string[];
    readonly state?: Partial<TState>;
}
export interface ChannelSource<TState = undefined> {
    activeTurn(): Promise<ActiveTurnSnapshot | undefined>;
    send(message: MessageContent, options: ChannelSendOptions<TState>): Promise<Delivery>;
    respond<const TResponses extends readonly Answer[]>(answers: StrictAnswers<TResponses>, options: ChannelRespondOptions<TState>): Promise<Delivery>;
}
export type ChannelFrom<TState = undefined> = (address: string) => ChannelSource<TState>;
export interface ChannelReceiveContext<TState = undefined> {
    readonly from: ChannelFrom<TState>;
}
export interface ChannelSession {
    readonly id: string;
    readonly auth: {
        readonly current: SessionAuthContext | null;
        readonly initiator: SessionAuthContext | null;
    };
    readonly turn: {
        readonly id: string;
        readonly sequence: number;
    };
}
export interface ChannelContext {
    readonly session: ChannelSession;
}
export interface ChannelContinuationOps {
}
export interface SessionReceipt {
    readonly sessionId: string;
    readonly deliveryId: string;
}
/** Options for `Session.send`. */
export interface SessionSendOptions {
    readonly clientTools?: MessageInput["clientTools"];
    readonly clientToolsAllowedByChannel?: true;
    readonly interactionTransport?: "http";
    readonly admissionOnly?: false;
    readonly auth?: SessionAuthContext | null;
    readonly context?: readonly string[];
    readonly ephemeralContext?: readonly string[];
    /** Names the delivery. The session answers each name once, so a second send with it starts no second turn. */
    readonly deliveryId?: string;
    readonly idempotencyKey?: string;
    readonly turnPolicy?: ChannelTurnPolicy;
    readonly history?: readonly SessionHistoryMessage[];
    readonly outputSchema?: JsonObject;
    readonly title?: string;
    /**
     * Dynamic schedules default to a new session. "thread" delivers into the target conversation so a person
     * can reply.
     */
    readonly session?: "new" | "thread";
}
/** Options for `Session.respond`. */
export type SessionRespondOptions = Pick<SessionSendOptions, "auth" | "deliveryId" | "idempotencyKey" | "interactionTransport" | "ephemeralContext">;
export type SessionReplyOptions = Pick<SessionSendOptions, "auth" | "idempotencyKey">;
/**
 * A handle on one session, as a channel gets it. `send`, `respond`, `cancel`, and `clear` resolve to a
 * receipt with the session's ID and the delivery's ID once the session accepted the command.
 */
export interface Session {
    readonly id: string;
    send(message: MessageContent, options?: SessionSendOptions): Promise<SessionReceipt>;
    reply(text: string, options?: SessionReplyOptions): Promise<SessionReceipt>;
    respond(answers: readonly Answer[], options?: SessionRespondOptions): Promise<SessionReceipt>;
    cancel(options?: {
        readonly auth?: SessionAuthContext | null;
        readonly turnId?: string | null;
    }): Promise<SessionReceipt>;
    clear(options?: {
        readonly auth?: SessionAuthContext | null;
        readonly interactionTransport?: "http";
    }): Promise<SessionReceipt>;
    emitData(kind: string, value: JsonValue, options?: {
        readonly id?: string;
        readonly auth?: SessionAuthContext | null;
    }): Promise<void>;
    compact(options?: {
        readonly auth?: SessionAuthContext | null;
    }): Promise<SessionReceipt>;
    end(): Promise<void>;
    active(): Promise<boolean>;
    getTurnState(): Promise<ActiveTurnSnapshot>;
}
export type AttachSessionFn = (sessionId: string) => Session;
export type ChannelResolveSession = (address: string) => Promise<Session | undefined>;
export interface RunInput {
    readonly initiatorAuth?: SessionAuthContext;
    readonly interactionTransport?: "http";
    readonly admissionOnly?: false;
    readonly auth?: SessionAuthContext | null;
    readonly capabilities?: {
        readonly requestInput?: boolean;
    };
    readonly continuationToken?: string;
    readonly externalInvocation?: {
        readonly continuationToken: string;
        readonly ownerKey: string;
    };
    readonly idempotencyKey?: string;
    readonly input?: {
        readonly clientTools?: MessageInput["clientTools"];
        readonly clientToolsAllowedByChannel?: true;
        readonly message?: MessageContent;
        readonly outputSchema?: JsonObject;
        readonly context?: readonly string[];
        readonly ephemeralContext?: readonly string[];
        readonly turnPolicy?: ChannelTurnPolicy;
    };
}
export interface RunHandle {
    readonly sessionId: string;
}
export type Runtime = Readonly<Record<string, (...args: never[]) => Promise<unknown>>>;
export type RouteSessionCreator = (input: RunInput & {
    readonly deliveryId?: string;
    readonly durableOperation?: true;
    readonly forwarding?: {
        readonly transport: SessionAuthContext;
        readonly principal: ForwardedSessionPrincipal;
    };
}) => Promise<RunHandle & {
    readonly deliveryId?: string;
}>;
export interface AgentToolDescription {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonObject;
    readonly approval: boolean;
}
export interface AgentDescription {
    readonly name: string;
    readonly description?: string;
    readonly tools: readonly AgentToolDescription[];
    readonly skills: readonly {
        readonly name: string;
        readonly description: string;
    }[];
}
export interface RouteHandlerArgs<TState = undefined> {
    readonly from: ChannelFrom<TState>;
    readonly to: ChannelTo;
    readonly resolveSession: ChannelResolveSession;
    attachSession: AttachSessionFn;
    /** Keeps the server from closing before `task` settles. */
    waitUntil: (task: Promise<unknown>) => void;
    params: Readonly<Record<string, string>>;
    requestIp: string | null;
    describe(): Promise<AgentDescription>;
    readonly experimental: {
        readonly subscriptions: {
            readonly emit: EmitChannelEventFn;
        };
    };
}
export type SessionRouteArgs = Pick<RouteHandlerArgs, "attachSession" | "params">;
export declare function attachRouteSessionCreator<TArgs extends SessionRouteArgs>(args: TArgs, createSession: RouteSessionCreator): TArgs;
export declare const readRouteSessionCreator: (args: SessionRouteArgs) => RouteSessionCreator | undefined;
export interface RouteDefinition<TState = undefined> {
    readonly method: "GET" | "HEAD" | "OPTIONS" | "POST";
    readonly path: string;
    readonly handler: (request: Request, args: RouteHandlerArgs<TState>) => Response | Promise<Response>;
}
export declare const GET: <TState = undefined>(path: string, handler: RouteDefinition<TState>["handler"]) => RouteDefinition<TState>;
export declare const HEAD: <TState = undefined>(path: string, handler: RouteDefinition<TState>["handler"]) => RouteDefinition<TState>;
export declare const OPTIONS: <TState = undefined>(path: string, handler: RouteDefinition<TState>["handler"]) => RouteDefinition<TState>;
export declare const POST: <TState = undefined>(path: string, handler: RouteDefinition<TState>["handler"]) => RouteDefinition<TState>;
export type CommittedLine = CommitLine<SessionEvent>;
export interface ChannelEventContext<TChannel = ChannelContinuationOps> {
    readonly channel: TChannel;
    readonly session: ChannelSession;
    readonly position: FactPosition;
    readonly view: SessionView;
    readonly waitUntil: (task: Promise<unknown>) => void;
}
export type ChannelEvents<TCtx = void> = {
    readonly [T in AuthoringEventType]?: (event: Extract<SessionEvent, {
        type: T;
    }>, ctx: ChannelEventContext<TCtx & ChannelContinuationOps>) => void | Promise<void>;
} & {
    readonly committed?: (line: CommittedLine, ctx: ChannelEventContext<TCtx & ChannelContinuationOps>) => void | Promise<void>;
};
export interface FetchFileResult {
    readonly bytes: Buffer;
    readonly mediaType?: string;
    readonly filename?: string;
}
export interface ReceiveInput<TReceiveTarget = Record<string, unknown>> extends ChannelSendOptions {
    readonly message: MessageContent;
    readonly target: Readonly<TReceiveTarget>;
}
export interface ChannelDefinition<TState = undefined, TCtx = void, TReceiveTarget = Record<string, unknown>, TMetadata extends Record<string, unknown> = Record<string, unknown>, TDelivery extends Delivery = Delivery> {
    readonly turnPolicy?: TurnPolicy;
    deliver?(payload: ChannelDelivery<TState>, ctx: TCtx & ChannelContext): ChannelDeliveryReplacement | void | Promise<ChannelDeliveryReplacement | void>;
    readonly state?: TState;
    context?(state: NonNullable<TState>, channel: ChannelContext): TCtx;
    readonly routes: readonly RouteDefinition<TState>[];
    receive?(input: ReceiveInput<TReceiveTarget>, ctx: ChannelReceiveContext<TState>): Promise<TDelivery>;
    readonly events?: ChannelEvents<TCtx>;
    readonly experimental?: {
        readonly subscriptions?: ChannelSubscriptionsDefinition;
    };
    /** Reads a file of a message. The worker calls it inside a model call, with the reference that `send` received. */
    readonly fetchFile?: (url: string) => Promise<Buffer | FetchFileResult | null>;
    readonly metadata?: (state: NonNullable<TState>) => TMetadata;
    /** eve checks a file that it stages against this. teve stages no file, so it reads nothing here. */
    readonly uploadPolicy?: unknown;
}
declare const receiveTargetMarker: unique symbol;
export interface TypedReceiveTarget<TTarget = Record<string, unknown>> {
    readonly [receiveTargetMarker]?: TTarget;
}
export type InferReceiveTarget<TChannel> = TChannel extends TypedReceiveTarget<infer TTarget> ? TTarget : Record<string, unknown>;
declare const CHANNEL: unique symbol;
/** What `defineChannel` returns. A file in `channels/` default-exports one. */
export interface Channel<TState = undefined, TReceiveTarget = Record<string, unknown>, TMetadata extends Record<string, unknown> = Record<string, unknown>, TDelivery extends Delivery = Delivery> extends TypedReceiveTarget<TReceiveTarget> {
    readonly [CHANNEL]: ChannelDefinition<TState, unknown, TReceiveTarget, TMetadata, TDelivery>;
    readonly routes: readonly RouteDefinition<TState>[];
    readonly receive?: ChannelDefinition<TState, unknown, TReceiveTarget, TMetadata, TDelivery>["receive"];
    readonly turnPolicy?: TurnPolicy;
}
export declare function defineChannel<TState = undefined, TCtx = void, TReceiveTarget = Record<string, unknown>, TMetadata extends Record<string, unknown> = Record<string, unknown>, TDelivery extends Delivery = Delivery>(definition: ChannelDefinition<TState, TCtx, TReceiveTarget, TMetadata, TDelivery>): Channel<TState, TReceiveTarget, TMetadata, TDelivery>;
export declare const channelDefinition: (value: unknown) => ChannelDefinition<any, any> | undefined;
/**
 * A session could not accept a command. eve's client builds one from a 409
 * response and asks `is()` about an error, so this has eve's constructor too.
 */
export declare class SessionNotActiveError extends EveError {
    static readonly errorName = "SessionNotActiveError";
    readonly code: "session_not_active" | "session_not_ready";
    readonly retryable: boolean;
    constructor(input?: string | {
        readonly retryable?: boolean;
    });
    /** Also true for an error that crossed an activity or HTTP boundary and kept only its name. */
    static is<T extends EveError>(this: {
        readonly errorName: string;
        readonly prototype: T;
    }, error: unknown): error is T;
}
export declare const isUnanswerableResponseError: (error: unknown) => boolean;
