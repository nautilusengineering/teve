import { type DynamicModelSelection, type ModelReasoning } from "./define.js";
export declare function gatewayContextWindow(modelId: string, report?: (reason: string) => void): Promise<number | undefined>;
export declare function resolveDelegatedGatewayModel(model: string, reasoning: ModelReasoning | undefined, tool: string): Promise<DynamicModelSelection>;
export declare function forgetGatewayCatalog(): void;
