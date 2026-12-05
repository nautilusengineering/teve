import type { Dispatcher1Wrapper } from "undici";
export declare class UnsafeDestinationError extends Error {
    constructor(message?: string);
}
export interface PublicDestinationPolicy {
    readonly allowLoopback: boolean;
}
type DispatcherRequestInit = Omit<RequestInit, "dispatcher"> & {
    readonly dispatcher: Dispatcher1Wrapper;
};
export declare function assertPublicHostname(hostname: string, policy: PublicDestinationPolicy): void;
export declare function createPublicDispatcher(policy: PublicDestinationPolicy): Promise<Dispatcher1Wrapper>;
export declare function findUnsafeDestinationError(error: unknown): UnsafeDestinationError | undefined;
export declare function fetchWithDispatcher(url: string | URL, init: DispatcherRequestInit): Promise<Response>;
export declare function readBoundedResponse(response: Response, maxResponseSize: number): Promise<Response>;
export declare function cancelResponseBody(response: Response): Promise<void>;
export declare class ResponseTooLargeError extends Error {
    constructor(maxResponseSize: number);
}
export {};
