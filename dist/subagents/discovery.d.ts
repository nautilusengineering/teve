import type { AgentLocation } from "../project.js";
export declare const internalAgentName: (parent: string, target: string) => string;
export declare const isInternalAgent: (name: string) => boolean;
export declare function specialistLocations(parent: AgentLocation): {
    target: string;
    location: AgentLocation;
}[];
export declare function requireNativeTasks(harness: string | null | undefined): void;
