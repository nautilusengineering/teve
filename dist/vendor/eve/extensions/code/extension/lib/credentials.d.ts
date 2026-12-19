import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
/** Options for {@link authenticateGitHub} and {@link authenticateVercel}. */
export interface BrokeredCredentialOptions {
    /** The credential to deliver to the sandbox. */
    readonly token: string;
    /**
     * `firewall` keeps the token outside the sandbox. `command` writes it into
     * git config or the CLI environment for backends without network policies.
     */
    readonly delivery?: "firewall" | "command";
    /** Consumer-owned network-policy merge for hosts and their injected headers. */
    readonly broker?: (sandbox: SandboxSession, rules: Record<string, Record<string, string>>) => Promise<void>;
}
/**
 * Makes a GitHub token available to `git` and `gh` in a sandbox.
 * Firewall delivery, the default, injects it as an authorization header for `github.com` and `api.github.com`; `command` delivery writes it into git config and `GH_TOKEN`.
 */
export declare function authenticateGitHub(sandbox: SandboxSession, options: BrokeredCredentialOptions): Promise<void>;
/**
 * Makes a Vercel token available to the Vercel CLI in a sandbox.
 * Firewall delivery, the default, injects it as a bearer authorization header for `vercel.com` and `api.vercel.com`; `command` delivery writes it into `VERCEL_TOKEN`.
 */
export declare function authenticateVercel(sandbox: SandboxSession, options: BrokeredCredentialOptions): Promise<void>;
