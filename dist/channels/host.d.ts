import { type Client } from "@temporalio/client";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
import { type SessionSchedule } from "../types.js";
import type { Delivery } from "../vendor/eve/shared/delivery.js";
import type { JsonObject } from "../vendor/eve/shared/json.js";
import { type MessageContent } from "../vendor/eve/shared/message-content.js";
import { type ChannelDefinition, type ChannelFrom, type ChannelOccurrence, type ChannelSendOptions, type ChannelHandoffOptions, type ChannelTo } from "./shims/channel.js";
export declare const EVE_CHANNEL = "eve";
export interface ChannelHandlerOptions {
    registry: AgentRegistry;
    client: Client;
    taskQueue?: string;
    /** Only this agent receives the default HTTP channel in development because its routes have fixed paths. */
    devAgent?: string;
}
export interface ChannelHandler {
    (request: Request, info?: {
        ip?: string | null;
    }): Promise<Response | undefined>;
    /** Resolves when the work that the routes started in the background has ended. */
    settled(): Promise<void>;
    routes(): string[];
    emit(input: {
        agent: string;
        channel: string;
        event: string;
        input: JsonObject;
        occurrence: ChannelOccurrence;
    }): Promise<boolean>;
    /**
     * Starts or continues a conversation from your side, through the channel's
     * `receive`. For a Chat SDK channel, `target` names the thread: `{ thread }`,
     * or `{ threadId, adapterName }`.
     */
    receive(input: ChannelSendOptions & {
        agent: string;
        channel: string;
        message: MessageContent;
        target: Readonly<Record<string, unknown>>;
    }): Promise<Delivery>;
}
export declare function receivingChannel(agent: LoadedAgent, reference: unknown): [name: string, channel: ChannelDefinition<any, any> & {
    receive: NonNullable<ChannelDefinition<any, any>["receive"]>;
}];
type ChannelHost = {
    registry: AgentRegistry;
    client: Client;
    taskQueue: string;
};
export declare function channelTo(host: ChannelHost, agent: LoadedAgent): ChannelTo;
export declare function channelFrom(host: ChannelHost, agent: string, channel: string, schedule?: SessionSchedule, handoff?: Pick<ChannelHandoffOptions, "turnPolicy">): ChannelFrom<any>;
/** Returns an HTTP request handler for the project's channels and their outbound delivery API. */
export declare function createChannelHandler(options: ChannelHandlerOptions): ChannelHandler;
export {};
