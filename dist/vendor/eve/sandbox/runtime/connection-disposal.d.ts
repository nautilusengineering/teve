import type { SandboxConnection } from "../provider.js";
export interface SandboxConnectionPooling<Connection extends SandboxConnection = SandboxConnection<object>> {
    readonly isReusable?: () => boolean;
    readonly reopen: () => Connection;
}
export declare function withSandboxConnectionDisposal<Connection extends SandboxConnection>(connection: Connection, dispose: () => Promise<void>, pooling?: SandboxConnectionPooling<Connection>): Connection;
export declare function sandboxConnectionDisposal(connection: SandboxConnection): (() => Promise<void>) | undefined;
export declare function sandboxConnectionPooling(connection: SandboxConnection): SandboxConnectionPooling | undefined;
