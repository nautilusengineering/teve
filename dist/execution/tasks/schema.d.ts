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
