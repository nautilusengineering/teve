import type { SandboxJson, SandboxSessionContext } from "../vendor/eve/sandbox/provider.js";
import { type SandboxSessionEndReason, type SandboxSessionState } from "../vendor/eve/sandbox/state.js";
import { type SandboxEnvironmentIdentity, type SandboxSelector } from "../vendor/eve/context/sandbox-environment.js";
import { type SandboxProviderResourceFile } from "../vendor/eve/shared/sandbox-provider.js";
import type { RuntimeSandboxSession } from "../vendor/eve/shared/sandbox-session.js";
export type { SandboxSessionEndReason, SandboxSessionState };
export interface SandboxDefinition {
    readonly selector: SandboxSelector;
    readonly environment: SandboxEnvironmentIdentity;
    readonly logicalPath: string;
    /** A hash of the sandbox file's own source, as in eve. A change to a file that it imports does not change it. */
    readonly revision: string;
}
export interface SandboxResources {
    readonly key?: string;
    readonly path?: string;
    readonly workspace: readonly SandboxProviderResourceFile[];
    readonly skills: readonly SandboxProviderResourceFile[];
}
export interface OpenedSandbox {
    readonly sandbox: RuntimeSandboxSession;
    record(): SandboxSessionState | null;
    running(): boolean;
    close(): Promise<void>;
}
export declare function buildSandboxResources(input: {
    buildDir: string;
    workspaceDir: string;
    skillDirs: readonly {
        name: string;
        dir: string;
    }[];
}): SandboxResources;
export type SandboxCaller = Pick<SandboxSessionContext["session"], "auth" | "turn">;
export declare class AgentSandbox {
    private readonly input;
    private readonly provider;
    private artifact;
    private version;
    private firstRefresh;
    private identity;
    constructor(input: {
        root: string;
        agent: string;
        sandboxDir: string;
        definition: SandboxDefinition;
        resources: SandboxResources;
        log: (message: string) => void;
    });
    get providerName(): string;
    private log;
    prepare(): Promise<SandboxJson>;
    private current;
    refreshTemplate(version: string | PromiseLike<string>, options?: {
        environment?: SandboxEnvironmentIdentity;
    }): Promise<void>;
    private refresh;
    private template;
    private build;
    private prepareContext;
    private context;
    open(sessionId: string, recorded: SandboxSessionState | null, caller?: SandboxCaller): Promise<OpenedSandbox>;
    private resume;
    private start;
    private wrap;
    private recordedProvider;
    end(sessionId: string, recorded: SandboxSessionState | null, reason: SandboxSessionEndReason): Promise<void>;
    idleTimeoutMs(recorded: SandboxSessionState | null): number | undefined;
    stopIdle(sessionId: string, recorded: SandboxSessionState | null): Promise<void>;
}
