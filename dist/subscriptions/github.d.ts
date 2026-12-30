import { type ChannelEvent, type ChannelOnEvent, type ChannelOnSubscribe, type ChannelSubscriptionsDefinition } from "../channels/shims/channel.js";
interface GitHubCiSubscriptionOptions {
    readonly onSubscribe: ChannelOnSubscribe;
    readonly onEvent?: (delivery: Parameters<ChannelOnEvent>[0]) => boolean | Promise<boolean>;
}
export declare function githubCiSubscriptions(options: GitHubCiSubscriptionOptions): ChannelSubscriptionsDefinition;
export declare function verifyGitHubWebhookSignature(secret: string, body: string | Uint8Array, signature: string | null | undefined): boolean;
export declare function describeGitHubCiEvent(event: ChannelEvent, channelName?: string): string;
export declare function createGitHubCiChannel(options: GitHubCiSubscriptionOptions & {
    readonly webhookSecret: string;
    readonly path?: string;
    readonly maxBodyBytes?: number;
}): import("../channels/shims/channel.js").Channel<undefined, Record<string, unknown>, Record<string, unknown>, import("../channels/shims/channel.js").Delivery<unknown>>;
export {};
