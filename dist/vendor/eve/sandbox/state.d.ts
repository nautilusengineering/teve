import type { SandboxSession } from "../public/definitions/sandbox.js";
import type { SandboxProviderRuntime } from "./provider.js";
import type { SandboxEnvironmentIdentity } from "../shared/sandbox-environment.js";
import type { SandboxDeleteOptions, SandboxPreparedArtifact } from "../shared/sandbox-provider.js";
export type SandboxSessionEndReason = "completed" | "expired" | "failed";
export interface SandboxSessionState {
    readonly generation?: string;
    readonly providerName: string;
    readonly state: SandboxPreparedArtifact;
    readonly stateProtocolVersion: number;
}
export interface SandboxRunning {
    readonly idleTimeoutMs: number;
}
export interface SandboxState {
    readonly session: SandboxSessionState | null;
    readonly running?: SandboxRunning;
}
export declare function clearSandboxRunning(state: SandboxState | undefined): SandboxState | undefined;
export declare function markSandboxRunning<Session extends {
    readonly sandboxState?: SandboxState;
}>(session: Session, idleTimeoutMs: number | undefined): Session;
export declare function isRetiredSandboxSessionState(state: SandboxSessionState): boolean;
type SandboxSessionStateAdopter = (state: SandboxSessionState) => SandboxPreparedArtifact | undefined;
export declare function withAdoptedSandboxSessionStates<Implementation extends object>(implementation: Implementation, adopt: SandboxSessionStateAdopter): Implementation;
export declare function resolvePersistedSandboxSessionState(state: SandboxSessionState | null | undefined, provider: SandboxProviderRuntime | undefined): SandboxSessionState | null;
interface RecordedSandboxProvider {
    readonly implementation: SandboxProviderRuntime["implementation"];
    readonly state: SandboxPreparedArtifact | null;
}
type RecordedSandboxProviderLookup = (state: SandboxPreparedArtifact | null, artifact: SandboxPreparedArtifact | undefined) => RecordedSandboxProvider | undefined;
export declare function withRecordedSandboxProvider<Implementation extends object>(implementation: Implementation, lookup: RecordedSandboxProviderLookup): Implementation;
export declare function resolveRecordedSandboxProvider(provider: Pick<SandboxProviderRuntime, "implementation">, state: SandboxPreparedArtifact | null, loadArtifact: () => Promise<SandboxPreparedArtifact | undefined>): Promise<RecordedSandboxProvider | undefined>;
export declare function recordedSandboxStopsIdle(provider: Pick<SandboxProviderRuntime, "implementation">, recorded: SandboxSessionState | null | undefined): boolean;
export type SandboxPreparation = (open: () => Promise<SandboxSession>) => Promise<void>;
export interface SandboxAccess {
    readonly environment?: SandboxEnvironmentIdentity;
    captureState(): Promise<SandboxState>;
    delete?(options?: SandboxDeleteOptions): Promise<void>;
    get(): Promise<SandboxSession | null>;
    open(): Promise<SandboxSession | null>;
    prepare(work?: SandboxPreparation): void;
    stop(): Promise<void>;
}
export {};
