import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
import type { GitHubConfig, GitHubLeaseRule } from "./github-shell.js";
export type LeaseRules = Readonly<Record<string, readonly GitHubLeaseRule[]>>;
export declare function withSessionGitHubLease<T>(input: {
    readonly abortSignal?: AbortSignal;
    readonly broker: GitHubConfig["broker"];
    readonly cleanupPaths: readonly string[];
    readonly owner: string;
    readonly rules: LeaseRules;
    readonly run: () => PromiseLike<T>;
    readonly sandbox: SandboxSession;
    readonly scopeKey?: string;
    readonly sessionId: string;
}): Promise<T>;
