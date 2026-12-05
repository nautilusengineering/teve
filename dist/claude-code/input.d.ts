export declare class TurnInput<T> implements AsyncIterable<T> {
    private readonly items;
    private ended;
    private wake;
    /**
     * Adds an item. Resolves to true once the reader has taken the item and
     * has come back for the next one, which is when the Agent SDK has written
     * the item to Claude Code. Resolves to false when the input ended first.
     */
    push(item: T): Promise<boolean>;
    end(): void;
    [Symbol.asyncIterator](): AsyncIterator<T>;
}
