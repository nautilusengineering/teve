import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
type ToolingSandbox = Pick<SandboxSession, "resolvePath" | "run" | "writeTextFile">;
/** Install CLI wrappers and signed commits. */
export declare function installCodeTooling(sandbox: ToolingSandbox, options?: {
    readonly vercel?: boolean;
}): Promise<void>;
export { authenticateGitHub, authenticateVercel, type BrokeredCredentialOptions, } from "./credentials.js";
