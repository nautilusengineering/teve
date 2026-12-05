import type { SandboxSession } from "./sandbox-session.js";
export declare const MODEL_SKILL_ROOT = "$HOME/.agents/skills";
export declare function resolveSandboxSkillRoot(input: {
    readonly sandbox: SandboxSession;
}): Promise<string>;
export declare function resolveSandboxModelPath(input: {
    readonly path: string;
    readonly sandbox: SandboxSession;
}): Promise<string>;
export declare function resolveSandboxSkillWritePath(input: {
    readonly name: string;
    readonly relativePath: string;
    readonly sandbox: SandboxSession;
}): Promise<string>;
