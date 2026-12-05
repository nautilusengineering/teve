import { type ClaudeCredentialCheck } from "./credentials.js";
import { type ClaudeSdk } from "./turn.js";
/**
 * Checks a token from `claude setup-token` with one short request in Claude
 * Code, and returns what Claude Code reported about the plan's limits. A
 * token cannot read the plan's usage by itself, so a request is the only way.
 */
export declare function checkClaudeCredential(token: string, options?: {
    sdk?: () => Promise<ClaudeSdk>;
    env?: Record<string, string | undefined>;
}): Promise<ClaudeCredentialCheck>;
