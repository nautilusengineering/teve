export declare const CLAUDE_AGENT_SDK = "@anthropic-ai/claude-agent-sdk";
export declare const CLAUDE_AGENT_SDK_VERSION = "0.3.328";
export declare const CLAUDE_AGENT_SDK_INSTALL = "pnpm add @anthropic-ai/claude-agent-sdk@0.3.328";
export declare function installedPackage(name: string, from?: string): {
    dir: string;
    version?: string;
} | undefined;
export declare const installedVersion: (name: string) => string | undefined;
export declare function agentSdkProblem(versionOf?: (name: string) => string | undefined): string | undefined;
