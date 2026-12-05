export declare function connectionToolName(connectionName: string, toolName: string): string;
export declare function assertNotConnectionOwned(input: {
    readonly connectionNames: Iterable<string>;
    readonly name: string;
    readonly remedy: string;
    readonly subject: string;
}): void;
