import type { SandboxSession } from "../shared/sandbox-session.js";
export declare const MODEL_SKILL_ROOT = "$HOME/.agents/skills";
export declare const HOST_SKILL_ROOT_ENV = "EVE_SKILLS_DIR";
export declare const MODEL_HOST_SKILL_ROOT = "$EVE_SKILLS_DIR";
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
