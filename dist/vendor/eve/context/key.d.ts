export interface ContextReader {
    get<T>(key: ContextKey<T>): T | undefined;
    require<T>(key: ContextKey<T>): T;
    has<T>(key: ContextKey<T>): boolean;
}
export interface ContextAccessor extends ContextReader {
    set<T>(key: ContextKey<T>, updater: T | ((current: T | undefined) => T)): T;
    ensure<T>(key: ContextKey<T>, create: () => T): T;
}
export interface ContextKeyCodec<T> {
    serialize(value: T): unknown;
    deserialize(data: unknown, ctx: ContextReader): T | Promise<T>;
}
export interface ContextKeyOptions<T> {
    readonly codec?: ContextKeyCodec<T>;
}
export declare class ContextKey<T> {
    readonly name: string;
    readonly codec?: ContextKeyCodec<T>;
    constructor(name: string, options?: ContextKeyOptions<T>);
}
export declare function resolveKey(name: string): ContextKey<unknown> | undefined;
