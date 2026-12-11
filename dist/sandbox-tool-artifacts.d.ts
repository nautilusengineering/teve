import type { AgentRegistry } from "./loader.js";
import type { ToolArtifactStorage, ToolArtifactStore } from "./tool-artifacts.js";
import type { SandboxSession } from "./vendor/eve/shared/sandbox-session.js";
export interface ResolvedArtifactSandbox {
    readonly sandbox: SandboxSession;
    close?(): Promise<void>;
}
export interface SandboxToolArtifactStoreOptions {
    resolveSandbox?: (scope: string, signal?: AbortSignal) => Promise<ResolvedArtifactSandbox | undefined>;
    directory?: string;
    cacheBytes?: number;
}
export declare function sandboxToolArtifactStore(options?: SandboxToolArtifactStoreOptions): ToolArtifactStore;
export declare function bindToolArtifactStorage(storage: ToolArtifactStorage | undefined, registry: AgentRegistry): ToolArtifactStorage | undefined;
