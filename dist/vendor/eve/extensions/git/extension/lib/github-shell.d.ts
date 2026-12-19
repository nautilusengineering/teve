import type { SessionAuthContext } from "../../../../../../sandbox/shims/context.js";
import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
import type { ToolContext } from "../../../../../../extensions/shims/tools.js";
import { type GitHubCoAuthor } from "./attribution.js";
export type { GitHubCoAuthor } from "./attribution.js";
/** One `gh`, `git`, or `gh-signed-commit` command for {@link executeGitHubShell} to run. */
export interface GitHubShellInput {
    readonly command: string;
    readonly description: string;
    /** The `owner/name` repository the command acts on, an `owner` for discovery, or omitted. */
    readonly repository?: string;
    readonly workingDirectory?: string;
}
/** Result of a command run by {@link executeGitHubShell}, with the token redacted from its output. */
export interface GitHubShellOutput {
    readonly exitCode: number;
    readonly stderr: string;
    readonly stdout: string;
    readonly truncated: boolean;
}
/** Resolves the co-author credited by this turn's GitHub publishing commands. */
export type GitHubAttribution = (ctx: ToolContext) => GitHubCoAuthor | null | PromiseLike<GitHubCoAuthor | null>;
interface GitHubConfigBase {
    /**
     * Resolves who the current turn publishes for. When it returns a person,
     * Resolves who the current turn publishes for. When it returns a person,
     * `gh-signed-commit` messages, pull request bodies, and the comments and
     * reviews it posts end with their `Co-authored-by` trailer—or with their
     * `commentFooter` on comments, reviews, and review replies when set. Return
     * `null` to publish without attribution. It
     * receives the `gh` tool's context, so `ctx.getToken` can resolve the
     * requester's linked accounts.
     */
    readonly attribution?: GitHubAttribution;
    readonly broker: (sandbox: SandboxSession, rules: Readonly<Record<string, readonly GitHubLeaseRule[]>> | null) => Promise<void>;
    readonly connector: string;
}
/** Mints GitHub App installation tokens scoped to the declared repository or owner. */
export interface GitHubAppConfig extends GitHubConfigBase {
    /** The only access control: commands run only when it returns `true`. */
    readonly authorize: GitHubAuthorize<GitHubAppAuthorizeRequest>;
    /**
     * Installation permissions each minted token carries, such as `"contents:write"`.
     * Omit it for every permission the App holds.
     */
    readonly permissions?: readonly string[];
    readonly principalType: "app";
}
/** Resolves the caller's own token through `ctx.getToken`, signing them in when needed. */
export interface GitHubUserConfig extends GitHubConfigBase {
    /** The only access control: commands run only when it returns `true`. */
    readonly authorize: GitHubAuthorize<GitHubUserAuthorizeRequest>;
    readonly principalType: "user";
}
/** Connect-brokered GitHub access: {@link GitHubAppConfig} for installation tokens or {@link GitHubUserConfig} for the caller's own token. */
export type GitHubConfig = GitHubAppConfig | GitHubUserConfig;
/** What an `authorize` callback sees before a `gh` command runs with the caller's own token. */
export interface GitHubUserAuthorizeRequest {
    /** The parsed command, such as `["gh", "pr", "view", "7", "--repo", "acme/widgets"]`. */
    readonly argv: readonly string[];
    /** The session's current caller, or `null` when the session has none. */
    readonly auth: SessionAuthContext | null;
    /** Always `null`: user tokens cannot be restricted to the declared repository. Use app tokens for repository allowlists. */
    readonly repository: null;
    /** The token Connect minted for this command, for API lookups. It reaches the command only after `authorize` returns `true`. */
    readonly token: string;
}
/** What an `authorize` callback sees before a `gh` command runs with an installation token. */
export interface GitHubAppAuthorizeRequest extends Omit<GitHubUserAuthorizeRequest, "repository"> {
    /** The repository the installation token is scoped to, or `null` for owner-wide access. */
    readonly repository: string | null;
    /** The owner whose installation minted the token. */
    readonly owner: string;
}
/** What an `authorize` callback receives before a `gh` command runs, for either principal type. */
export type GitHubAuthorizeRequest = GitHubAppAuthorizeRequest | GitHubUserAuthorizeRequest;
/** Decides whether the session's caller may run one `gh` command; the agent's only access control. */
export type GitHubAuthorize<Request extends GitHubAuthorizeRequest = GitHubAuthorizeRequest> = (request: Request) => boolean | Promise<boolean>;
/** One network-policy rule for a GitHub host: requests that match get the given headers set. Passed to the `broker` callback. */
export interface GitHubLeaseRule {
    readonly match?: {
        readonly headers?: readonly {
            readonly key?: {
                readonly exact: string;
            };
            readonly value?: {
                readonly exact?: string;
                readonly regex?: string;
            };
        }[];
        readonly path?: {
            readonly regex: string;
        };
    };
    readonly transform: readonly {
        readonly headers: Readonly<Record<string, string>>;
    }[];
}
interface GitHubShellDependencies {
    /** The calling tool's context, passed to `attribution`. */
    readonly context?: ToolContext;
    readonly auth?: SessionAuthContext | null;
    readonly getConnectToken?: (connector: string, params: {
        authorizationDetails: {
            type: "github_app_installation";
            org: string;
            repositories?: string[];
            permissions?: string[];
        }[];
        subject: {
            type: "app";
        };
    }) => Promise<string>;
    /** Resolves and re-authorizes user-scoped providers; the tool's `ctx.getToken` and `ctx.requireAuth`. */
    readonly getToken?: ToolContext["getToken"];
    readonly requireAuth?: ToolContext["requireAuth"];
    readonly getSandbox: () => Promise<SandboxSession>;
    /**
     * Orders this session's own credential leases in process; every `ctx.getSandbox()` call returns
     * a new handle. Sessions that share a sandbox are serialized by a lock inside the sandbox.
     */
    readonly sessionId: string;
    /** Stops waiting for another command's credential lease when the tool call is cancelled. */
    readonly abortSignal?: AbortSignal;
}
/**
 * Thrown when a GitHub command's own input is refused before it runs, such as
 * shell syntax, a working directory outside the workspace, or a missing body
 * file. The agent can fix these by changing the call.
 */
export declare class GitHubCommandInputError extends Error {
    constructor(message: string);
}
/**
 * Type guard for {@link GitHubCommandInputError}.
 *
 * Uses `err.name` rather than `instanceof` because consumers and eve can end
 * up with different class identities after bundling.
 */
export declare function isGitHubCommandInputError(err: unknown): err is GitHubCommandInputError;
/** Approval check for a GitHub shell tool: denies input that is not a valid `gh`, `git`, or `gh-signed-commit` command, and otherwise requires no approval of its own. */
export declare function githubShellApproval(input: GitHubShellInput | undefined): "not-applicable" | {
    type: "denied";
    reason: string;
};
/**
 * Runs one `gh`, `git`, or `gh-signed-commit` command in the sandbox with a Connect-brokered GitHub token.
 * The command runs only when the config's `authorize` callback returns `true`; the sandbox process sees a placeholder token that the `broker` network rules swap for the real one. Throws when GitHub access is not configured, the input is invalid, or the caller is not authorized.
 */
export declare function executeGitHubShell(input: GitHubShellInput, config: GitHubConfig | undefined, dependencies: GitHubShellDependencies): Promise<GitHubShellOutput>;
export declare function parseCommand(command: string): string[];
