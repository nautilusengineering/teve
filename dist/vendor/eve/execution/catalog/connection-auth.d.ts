import type { ConnectionRegistry } from "../../../../connections/shims/eve.js";
import { createAuthorizationExecution, type ScopedAuthorization } from "../../../../connections/shims/eve.js";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
import { type ConnectionClient, type ConnectionToolMetadata } from "../../shared/connection-types.js";
export interface ConnectionSession {
    readonly auth: ReturnType<typeof createAuthorizationExecution>;
    readonly client: ConnectionClient;
    readonly scoped: ScopedAuthorization | undefined;
}
export declare function completeConnectionSignIn(registry: ConnectionRegistry, connection: ResolvedConnectionDefinition): Promise<ConnectionSession>;
export type ConnectionListing = {
    readonly tools: readonly ConnectionToolMetadata[];
} | {
    readonly authorization: ScopedAuthorization;
    readonly error: unknown;
} | {
    readonly error?: unknown;
    readonly failure: string;
};
export declare function listConnectionTools(connection: ResolvedConnectionDefinition, { auth, client, scoped }: ConnectionSession): Promise<ConnectionListing>;
export declare function listToolMetadata(connection: Pick<ResolvedConnectionDefinition, "connectionName" | "tools">, client: ConnectionClient): Promise<readonly ConnectionToolMetadata[]>;
export declare function listingFailureMessage(connectionName: string, error: unknown): string;
