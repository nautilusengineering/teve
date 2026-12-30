import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
type RootSandbox = Pick<SandboxSession, "resolvePath" | "run">;
export type RepositoryRoot = {
    readonly root: string;
} | {
    readonly refused: string;
    readonly outsideWorkTree?: boolean;
};
export declare function validateRepositoryRoot(sandbox: RootSandbox, root: string): Promise<RepositoryRoot>;
export {};
