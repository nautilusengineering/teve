export declare function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T>;
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;
