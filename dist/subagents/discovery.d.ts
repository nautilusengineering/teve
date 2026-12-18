export declare const internalAgentName: (parent: string, target: string) => string;
export declare const isInternalAgent: (name: string) => boolean;
export declare function specialistDirectories(parent: string): {
    target: string;
    dir: string;
}[];
export declare function requireNativeTasks(harness: string | null | undefined): void;
