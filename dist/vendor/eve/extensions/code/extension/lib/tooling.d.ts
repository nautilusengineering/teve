import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
import { GH_SIGNED_COMMIT_SOURCE } from "../../../../public/internal/git.js";
export { GH_SIGNED_COMMIT_SOURCE };
export declare function toolingPaths(sandbox: Pick<SandboxSession, "resolvePath">): {
    root: string;
    trustedRoot: string;
    env: string;
    ghReal: "/usr/local/lib/eve-code/gh";
    ghWrapper: string;
    vercelWrapper: string;
    signedCommit: string;
    trustedSignedCommit: "/usr/local/lib/eve-code/gh-signed-commit";
};
export declare function ghWrapperSource(sandbox: Pick<SandboxSession, "resolvePath">): string;
export declare function vercelWrapperSource(sandbox: Pick<SandboxSession, "resolvePath">): string;
