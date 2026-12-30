export declare function connectionToolName(connectionName: string, toolName: string): string;
export declare function assertNotConnectionOwned(input: {
    readonly connectionNames: Iterable<string>;
    readonly name: string;
    readonly remedy: string;
    readonly subject: string;
}): void;
export declare function assertSubscriptionSourceNamesDistinct(input: {
    readonly channelNames: ReadonlySet<string>;
    readonly connectionNames: readonly string[];
}): void;
export declare function assertStaticConnectionOwnership(input: {
    readonly connectionNames: readonly string[];
    readonly subagentNames: readonly string[];
    readonly toolNames: readonly string[];
}): void;
