import type { SandboxConnection } from "../../sandbox/provider.js";
import type { SandboxCommandResult, SandboxProcess, SandboxRunOptions, SandboxSpawnOptions } from "../../shared/sandbox-session.js";
export interface ConnectionCommandOptions {
    readonly signal?: AbortSignal;
    readonly command: string;
    readonly env: Readonly<Record<string, string>>;
    readonly workingDirectory: string;
}
export type ConnectionCommandRunner = (options: ConnectionCommandOptions) => Promise<SandboxCommandResult>;
export type ConnectionBoundedSpawner = (options: ConnectionCommandOptions) => Promise<SandboxProcess>;
export interface ConnectionFastPaths {
    readonly jobsRoot?: string;
    readonly runFast?: ConnectionCommandRunner;
    readonly runLogin?: ConnectionCommandRunner;
    readonly skillsRoot?: string;
    readonly spawnBounded?: ConnectionBoundedSpawner;
}
export interface InternalCommandOptions extends SandboxRunOptions {
    readonly maxOutputBytes?: number;
}
export type SessionCommandRunner = (options: InternalCommandOptions) => Promise<SandboxCommandResult>;
export type SessionBoundedSpawner = (options: SandboxSpawnOptions) => Promise<SandboxProcess>;
export interface SessionFastPaths {
    readonly jobsRoot?: string;
    readonly runFast?: SessionCommandRunner;
    readonly skillsRoot?: string;
    readonly spawnBounded?: SessionBoundedSpawner;
}
export declare function withConnectionFastPaths<Connection extends SandboxConnection<object>>(connection: Connection, paths: ConnectionFastPaths): Connection;
export declare function getConnectionFastPaths(connection: SandboxConnection<object>): ConnectionFastPaths | undefined;
export declare function withSessionFastPaths<Session extends object>(session: Session, paths: SessionFastPaths): Session;
export declare function getSessionJobsRoot(sandbox: object): string | undefined;
export declare function getSessionSkillsRoot(sandbox: object): string | undefined;
export declare function forwardSessionFastPaths<Target extends object>(source: object, target: Target, wrapSignal?: (signal: AbortSignal | undefined) => AbortSignal): Target;
export declare function runInternalCommand(sandbox: {
    readonly run: (options: SandboxRunOptions) => PromiseLike<SandboxCommandResult>;
}, options: InternalCommandOptions): Promise<SandboxCommandResult>;
export declare function spawnBoundedCommand(sandbox: {
    readonly spawn: (options: SandboxSpawnOptions) => PromiseLike<SandboxProcess>;
}, options: SandboxSpawnOptions): Promise<SandboxProcess>;
