import type { SessionAuth, SessionParent, SessionTurn } from "../../../sandbox/shims/context.js";
import type { SandboxProviderRuntime } from "../sandbox/provider.js";
import { type RuntimeSandboxSession, type SandboxEnvironment, type SandboxEnvironmentIdentity, type SandboxOpenArguments, type SandboxSession } from "../shared/sandbox-session.js";
export type { SandboxEnvironment, SandboxEnvironmentIdentity, SandboxOpenArguments };
/** What eve passes to a {@link SandboxSelector}: the session the sandbox is opened for. */
export interface SandboxSelectorContext {
    readonly session: {
        readonly auth: SessionAuth;
        readonly id: string;
        readonly parent?: SessionParent;
        readonly turn: SessionTurn;
    };
}
/**
 * The function passed to `defineSandbox()` that opens the session's sandbox, usually with
 * `environment.open()`.
 */
export type SandboxSelector = (context: SandboxSelectorContext) => Promise<RuntimeSandboxSession> | RuntimeSandboxSession;
interface ConstructorRuntime {
    open(input: {
        readonly environment: object;
        readonly options: object | undefined;
        readonly provider: SandboxProviderRuntime;
    }): Promise<RuntimeSandboxSession>;
}
export declare function createSandboxEnvironment<Options extends object | undefined = object, Session extends SandboxSession = SandboxSession>(runtime: SandboxProviderRuntime): SandboxEnvironment<Options, Session>;
export declare function getSandboxEnvironmentRuntime(environment: SandboxEnvironmentIdentity): SandboxProviderRuntime;
export declare function bindSandboxEnvironment(selector: SandboxSelector, environment: SandboxEnvironmentIdentity): SandboxSelector;
export declare function getBoundSandboxEnvironment(value: unknown): SandboxEnvironmentIdentity | undefined;
export declare function isSandboxEnvironment(value: unknown): value is SandboxEnvironmentIdentity;
export declare function runWithSandboxConstructorRuntime<T>(runtime: ConstructorRuntime, callback: () => Promise<T> | T): Promise<T>;
