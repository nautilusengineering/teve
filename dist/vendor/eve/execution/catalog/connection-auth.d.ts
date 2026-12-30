import type { ContextReader } from "../../context/key.js";
import type { ConnectionRegistry } from "../../../../connections/shims/eve.js";
import { createAuthorizationExecution, type ScopedAuthorization } from "../../../../connections/shims/eve.js";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
import { type ConnectionClient, type ConnectionToolMetadata } from "../../shared/connection-types.js";
export interface ConnectionSession {
    readonly auth: ReturnType<typeof createAuthorizationExecution>;
    readonly client: ConnectionClient;
    readonly scoped: ScopedAuthorization | undefined;
}
export declare function completeConnectionSignIn(registry: ConnectionRegistry, connection: ResolvedConnectionDefinition, ctx?: ContextReader): Promise<ConnectionSession>;
export type ConnectionListing = {
    readonly tools: readonly ConnectionToolMetadata[];
} | {
    readonly authorization: ScopedAuthorization;
    readonly error: unknown;
} | {
    readonly error?: unknown;
    readonly failure: string;
};
export declare function listConnectionTools(connection: ResolvedConnectionDefinition, session: ConnectionSession, options?: {
    readonly refresh?: boolean;
}): Promise<ConnectionListing>;
export declare function authorizationRequired(name: string, { auth, scoped }: Pick<ConnectionSession, "auth" | "scoped">, error: unknown): Exclude<ConnectionListing, {
    readonly tools: unknown;
}>;
export declare class ListingTimeoutError extends Error {
}
export declare function withListingDeadline<T>(connectionName: string, subject: "events" | "tools", list: () => Promise<T>, timeoutMs?: number): Promise<T>;
export declare function listToolMetadata(connection: Pick<ResolvedConnectionDefinition, "connectionName" | "listingTimeoutMs" | "tools">, client: ConnectionClient, options?: {
    readonly refresh?: boolean;
}): Promise<readonly ConnectionToolMetadata[]>;
export declare function listingFailureMessage(connectionName: string, error: unknown): string;
