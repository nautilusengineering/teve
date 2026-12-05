export interface ProgramCheckpoint {
    readonly version: string;
    readonly programId: string;
    readonly step: number;
    readonly sourceDigest: string;
    readonly deadlineMs: number;
    readonly toolNames?: readonly string[];
    readonly agentNames: readonly string[];
    readonly maxSubagents: number;
    readonly agentCalls: number;
    readonly hostCalls: number;
    readonly completedHostCalls: number;
    readonly logBytes: number;
    readonly pending: readonly {
        readonly index: number;
        readonly interruptionId: string;
    }[];
}
export declare function signCheckpoint(state: ProgramCheckpoint, runnerToken: string, key: string): string;
export declare function readCheckpoint(continuation: string, keys: readonly string[]): {
    state: ProgramCheckpoint;
    runnerToken: string;
};
