import { z } from "zod";
import type { GitHubAppAuthorizeRequest, GitHubAttribution, GitHubAuthorize, GitHubConfig, GitHubUserAuthorizeRequest } from "./lib/github-shell.js";
export type { GitHubLeaseRule } from "./lib/github-shell.js";
export type { GitHubCoAuthor } from "./lib/github-shell.js";
export type { GitHubAppAuthorizeRequest, GitHubAuthorize, GitHubAuthorizeRequest, GitHubUserAuthorizeRequest, } from "./lib/github-shell.js";
/**
 * Callback that installs GitHub credential header rules into the sandbox's network policy for one command or a coalesced batch of concurrent same-session `gh` commands, then receives `null` to remove them.
 * It must preserve the consumer's other network rules.
 */
export type GitHubLeaseBroker = GitHubConfig["broker"];
export type { GitHubAttribution } from "./lib/github-shell.js";
/**
 * Adds GitHub support to an agent: GitHub instructions and a `pr` skill.
 * With `github` config, it also adds the Connect-brokered `gh` tool and signed commits; without it, the agent uses the `gh` and `git` CLIs from its own shell.
 */
declare const _default: import("@nautilusengineering/teve/extension").ExtensionHandle<z.ZodObject<{
    github: z.ZodOptional<z.ZodDiscriminatedUnion<[z.ZodObject<{
        connector: z.ZodString;
        broker: z.ZodCustom<(sandbox: import("../../../shared/sandbox-session.js").SandboxSession, rules: Readonly<Record<string, readonly import("./lib/github-shell.js").GitHubLeaseRule[]>> | null) => Promise<void>, (sandbox: import("../../../shared/sandbox-session.js").SandboxSession, rules: Readonly<Record<string, readonly import("./lib/github-shell.js").GitHubLeaseRule[]>> | null) => Promise<void>>;
        attribution: z.ZodOptional<z.ZodCustom<GitHubAttribution, GitHubAttribution>>;
        authorize: z.ZodCustom<GitHubAuthorize<GitHubAppAuthorizeRequest>, GitHubAuthorize<GitHubAppAuthorizeRequest>>;
        permissions: z.ZodOptional<z.ZodArray<z.ZodString>>;
        principalType: z.ZodLiteral<"app">;
    }, z.core.$strip>, z.ZodObject<{
        connector: z.ZodString;
        broker: z.ZodCustom<(sandbox: import("../../../shared/sandbox-session.js").SandboxSession, rules: Readonly<Record<string, readonly import("./lib/github-shell.js").GitHubLeaseRule[]>> | null) => Promise<void>, (sandbox: import("../../../shared/sandbox-session.js").SandboxSession, rules: Readonly<Record<string, readonly import("./lib/github-shell.js").GitHubLeaseRule[]>> | null) => Promise<void>>;
        attribution: z.ZodOptional<z.ZodCustom<GitHubAttribution, GitHubAttribution>>;
        authorize: z.ZodCustom<GitHubAuthorize<GitHubUserAuthorizeRequest>, GitHubAuthorize<GitHubUserAuthorizeRequest>>;
        principalType: z.ZodLiteral<"user">;
    }, z.core.$strip>], "principalType">>;
}, z.core.$strip>>;
export default _default;
