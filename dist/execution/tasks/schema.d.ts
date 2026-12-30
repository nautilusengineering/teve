import type { DynamicModelSelection } from "../../define.js";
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
export declare const agentModels: (tool: object) => AgentModelChoice[] | undefined;
export declare function agentModelSchema(models: readonly {
    key: string;
    description: string;
}[]): {
    type: string;
    required: string[];
    additionalProperties: boolean;
    properties: {
        message: {
            type: string;
            description: string;
        };
        taskId: {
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
