import type { JSONValue } from "ai";
import type { FileRef } from "../../types.js";
import type { JsonObject } from "../../vendor/eve/protocol/session-events/json.js";
export type ProgramContinuation = string;
export type ProgramToolCatalog = readonly {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}[];
export type ProgramAgents = Readonly<Record<string, {
    readonly description: string;
}>>;
export interface ProgramQuestion {
    readonly prompt: string;
    readonly title?: string;
    readonly display?: "confirmation" | "select" | "text";
    readonly allowFreeform?: boolean;
    readonly initialOptionId?: string;
    readonly options?: readonly {
        readonly id: string;
        readonly label: string;
        readonly description?: string;
        readonly style?: "danger" | "default" | "primary";
    }[];
}
export type ProgramHostAction = {
    readonly kind: "agent";
    readonly target: string;
    readonly input: {
        readonly message: string;
        readonly model?: string;
        readonly reasoning?: string;
        readonly outputSchema?: JsonObject;
        readonly files?: readonly FileRef[];
    };
} | {
    readonly kind: "tool";
    readonly target: string;
    readonly input: JSONValue;
} | {
    readonly kind: "ask";
    readonly request: ProgramQuestion;
} | {
    readonly kind: "sleep";
    readonly seconds: number;
};
export type ProgramHostRequest = ProgramHostAction & {
    readonly index: number;
};
export type ProgramHostOutcome = {
    readonly index: number;
} & ({
    readonly status: "completed";
    readonly output: JSONValue;
} | {
    readonly status: "failed";
    readonly error: string;
});
export interface ProgramProgress {
    readonly index: number;
    readonly update: JSONValue;
}
export type ProgramStepInput = {
    readonly programId: string;
} & ({
    readonly step: 0;
    readonly js: string;
    readonly agents: ProgramAgents;
    readonly tools?: ProgramToolCatalog;
    readonly maxSubagents: number;
    readonly startedAtMs: number;
} | {
    readonly step: number;
    readonly continuation: ProgramContinuation;
    readonly outcomes: readonly ProgramHostOutcome[];
});
interface ProgramStepRecords {
    readonly progress: readonly ProgramProgress[];
    readonly logs: readonly string[];
    readonly completedHostCalls: number;
}
export type ProgramStepResult = ProgramStepRecords & ({
    readonly status: "completed";
    readonly result: JSONValue;
} | {
    readonly status: "failed";
    readonly code: string;
    readonly error: string;
} | {
    readonly status: "interrupted";
    readonly continuation: ProgramContinuation;
    readonly requests: readonly ProgramHostRequest[];
});
export interface CodeModeActivities {
    runWorkflowProgramStep(input: ProgramStepInput): Promise<ProgramStepResult>;
}
export {};
