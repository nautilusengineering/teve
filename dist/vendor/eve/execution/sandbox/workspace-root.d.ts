export interface WorkspaceSandbox {
    resolvePath(path: string): string;
    run(input: {
        signal?: AbortSignal;
        command: string;
    }): PromiseLike<{
        exitCode: number;
        stderr: string;
        stdout: string;
    }>;
}
export declare function resolveInWorkspace(sandbox: WorkspaceSandbox, path: string | undefined, label: string, abortSignal?: AbortSignal): Promise<{
    readonly path: string;
    readonly workspace: string;
}>;
