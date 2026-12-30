import { type DynamicModelSelection } from "../../define.js";
import type { AgentToolModelResolver } from "../../tools/agent.js";
export declare const agentTaskSchema: {
    type: string;
    properties: {
        message: {
            type: string;
            description: string;
        };
        taskId: {
            type: string;
            description: string;
        };
    };
    required: string[];
    additionalProperties: boolean;
};
export declare const AGENT_MODELS: unique symbol;
export type AgentModelChoice = {
    key: string;
    description: string;
    selection: DynamicModelSelection;
};
export declare const agentModels: (tool: object) => "*" | AgentToolModelResolver | AgentModelChoice[] | undefined;
export declare const EXPLICIT_AGENT_REASONING: ("high" | "low" | "medium" | "minimal" | "none" | "provider-default" | "xhigh")[];
export declare function openAgentModelSchema(): {
    type: string;
    required: string[];
    additionalProperties: boolean;
    properties: {
        taskId: {
            type: string;
            description: string;
        };
        message: {
            type: string;
            description: string;
        };
        model: {
            type: string;
            description: string;
        };
        reasoning: {
            type: string;
            enum: ("high" | "low" | "medium" | "minimal" | "none" | "provider-default" | "xhigh")[];
            description: string;
        };
    };
};
export declare function agentModelSchema(models: readonly {
    key: string;
    description: string;
}[]): {
    type: string;
    required: string[];
    additionalProperties: boolean;
    properties: {
        taskId: {
            type: string;
            description: string;
        };
        message: {
            type: string;
            description: string;
        };
        model: {
            type: string;
            enum: string[];
            description: string;
        };
    };
};
export declare function agentModelValidationSchema(schema: Record<string, unknown>): Record<string, unknown>;
