import { type Experimental_DecisionModel } from "ai";
import type { ApprovalPolicy } from "../../approval/definition.js";
import type { AgentModelOptionsDefinition } from "../../prompt-cache.js";
export type * from "../../approval/definition.js";
export interface AutoApprovalOptions {
    readonly model?: Experimental_DecisionModel;
    readonly modelOptions?: Pick<AgentModelOptionsDefinition, "providerOptions">;
    readonly instructions?: string;
    readonly criteria?: {
        readonly clear?: string;
        readonly caution?: string;
    };
}
export declare function always<T = unknown>(): ApprovalPolicy<T>;
export declare function never<T = unknown>(): ApprovalPolicy<T>;
export declare function once<T = unknown>(): ApprovalPolicy<T>;
export declare function steered<T = unknown>(): ApprovalPolicy<T>;
export declare function auto<T = unknown>(options?: AutoApprovalOptions): ApprovalPolicy<T>;
