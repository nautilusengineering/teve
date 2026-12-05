import type { ChildBinding } from "./types.js";
export declare function childStreamPath(parent: string, callId: string, childId: string): string;
export declare function validChildBinding(binding: ChildBinding, workflowId: string): boolean;
