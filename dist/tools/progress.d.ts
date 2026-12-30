export interface ProgressPublisher {
    start(label: string): void;
    publish(update: unknown, label?: string): void;
    close(): Promise<void>;
}
export declare function callProgress(callId: string, signal: AbortSignal, warn: (message: string) => void): ProgressPublisher;
export declare function toolOutputOf(result: unknown, report?: (update: unknown) => void): Promise<unknown>;
