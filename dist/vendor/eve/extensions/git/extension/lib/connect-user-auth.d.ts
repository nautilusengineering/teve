import { deleteTokenCacheEntry, getTokenResponse, startAuthorization } from "@vercel/connect";
import { type InteractiveAuthorizationDefinition } from "@nautilusengineering/teve/connections";
export interface ConnectUserClient {
    readonly getTokenResponse: typeof getTokenResponse;
    readonly startAuthorization: typeof startAuthorization;
    readonly deleteTokenCacheEntry: typeof deleteTokenCacheEntry;
}
export declare function connectUserAuthorization(connector: string, client?: ConnectUserClient): InteractiveAuthorizationDefinition;
