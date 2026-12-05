import type { ClaudeCredential } from "./credentials.js";
export declare function nativeModelId(model: string): string;
export declare const PLAN_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";
type Environment = Record<string, string | undefined>;
export declare function credentialEnv(source: Environment, credential: ClaudeCredential): Environment;
export declare function credentialProblem(source?: Environment): string | undefined;
export interface ClaudeEnvOptions {
    home: string;
    configDir: string;
}
/**
 * Isolate each turn's HOME and credential. Claude Code prefers API keys over plan tokens, so exposing
 * both can bill the wrong account.
 */
export declare function claudeEnv(options: ClaudeEnvOptions, source?: Environment): Record<string, string>;
export {};
