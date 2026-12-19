import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
export interface ProjectInstructionsFile {
    readonly path: string;
    readonly content: string;
}
export declare function readProjectInstructions(sandbox: Pick<SandboxSession, "resolvePath" | "run">): Promise<ProjectInstructionsFile | null>;
export declare function formatProjectInstructions(file: ProjectInstructionsFile): string;
