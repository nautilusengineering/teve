import type { SandboxProviderRuntime } from "./provider.js";
import type { SandboxPreparedArtifact } from "../shared/sandbox-provider.js";
import type { SandboxAccess, SandboxPreparation, SandboxRunning, SandboxSessionEndReason, SandboxSessionState, SandboxState } from "../shared/sandbox-session.js";
export type { SandboxAccess, SandboxPreparation, SandboxRunning, SandboxSessionEndReason, SandboxSessionState, SandboxState, };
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
type RecordedSandboxProviderLookup = (state: SandboxPreparedArtifact | null, artifact: SandboxPreparedArtifact | undefined) => Promise<RecordedSandboxProvider | undefined>;
type RecordedSandboxStopsIdleCheck = (state: SandboxPreparedArtifact | null) => boolean;
export declare function withRecordedSandboxProvider<Implementation extends object>(implementation: Implementation, lookup: RecordedSandboxProviderLookup, stopsIdle: RecordedSandboxStopsIdleCheck): Implementation;
export declare function resolveRecordedSandboxProvider(provider: Pick<SandboxProviderRuntime, "implementation">, state: SandboxPreparedArtifact | null, loadArtifact: () => Promise<SandboxPreparedArtifact | undefined>): Promise<RecordedSandboxProvider | undefined>;
export declare function recordedSandboxStopsIdle(provider: Pick<SandboxProviderRuntime, "implementation">, recorded: SandboxSessionState | null | undefined): boolean;
