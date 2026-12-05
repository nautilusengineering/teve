import type { ChannelEventCatalog, ChannelEventDefinition } from "../channels/shims/channel.js";
import type { JsonObject } from "../vendor/eve/shared/json.js";
export declare function readEventCatalog(catalog: ChannelEventCatalog): Promise<readonly ChannelEventDefinition[]>;
export declare function closestEventsHint(event: string, catalog: readonly Pick<ChannelEventDefinition, "name" | "description">[]): string;
export declare function checkEventInput(definition: ChannelEventDefinition, value: unknown): Promise<JsonObject>;
export declare function subscriptionEventSignature(channelName: string, definition: ChannelEventDefinition): string;
export declare function frameUntrustedSubscriptionMessage(input: {
    channelName: string;
    eventName: string;
    occurrenceId: string;
    text: string;
}): string;
