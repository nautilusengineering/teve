type CommandOutput = {
    readonly stderr: string;
    readonly stdout: string;
};
export declare function commandFailureDetail(result: CommandOutput): string;
export {};
