export interface StateHandle<T> {
    get(): T;
    update(fn: (current: T) => T): void;
}
export declare function defineState<T>(name: string, initial: () => T): StateHandle<T>;
