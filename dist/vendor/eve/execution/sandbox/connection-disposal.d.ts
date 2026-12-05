import type { SandboxConnection } from "../../sandbox/provider.js";
export declare function withSandboxConnectionDisposal<Connection extends SandboxConnection>(connection: Connection, dispose: () => Promise<void>): Connection;
export declare function sandboxConnectionDisposal(connection: SandboxConnection): (() => Promise<void>) | undefined;
