import type { JSONValue } from "ai";
import { RELAY_ID_PREFIX, type ChildAdmission } from "./execution/tasks/types.js";
import type { RunToolInput } from "./activities.js";
import type { ApprovalResponse } from "./approval/definition.js";
import type { ApprovalMemory, EvaluatedApproval } from "./approval/evaluation.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { SessionEvent } from "./types.js";
import type { InteractionOpenedData, InteractionOutcome } from "./vendor/eve/protocol/session-events/families/interaction.js";
import type { Answer } from "./vendor/eve/protocol/session-events/families/response.js";
export declare const CLIENT_TOOL_TIMEOUT_MS: number;
export declare const APPROVAL_TIMEOUT_MS: number;
export declare const APPROVAL_ID_PREFIX = "approval_";
export { RELAY_ID_PREFIX };
export declare const isBudgetInteraction: (id: string) => boolean;
export declare const usesRespondUpdate: (id: string) => boolean;
export declare const APPROVAL_OPTIONS: readonly [{
    readonly id: "approve";
    readonly label: "Approve";
    readonly style: "primary";
}, {
    readonly id: "deny";
    readonly label: "Deny";
    readonly style: "danger";
}];
export interface RespondInput {
    deliveryId: string;
    answers: readonly Answer[];
    auth: SessionAuthContext;
    ephemeralContext?: readonly string[];
}
export interface RespondReceipt {
    deliveryId: string;
    responseIds: string[];
    /** The delegated session has not confirmed this answer yet. Follow response.settled for its decision. */
    pending?: true;
}
type ClientToolOpenedData = Omit<InteractionOpenedData, "request"> & {
    request: {
        kind: "client-tool";
        prompt: string;
    };
};
export type TeveInteractionOpenedData = InteractionOpenedData | ClientToolOpenedData;
export type PendingInteraction = TeveInteractionOpenedData & {
    outputSchema?: Record<string, unknown>;
    /** Requester-only metadata. The claim secret and digest stay private. */
    claimed?: boolean;
    expiresAt?: number;
    turnId: string;
    toolName: string;
    input: JSONValue;
};
type HumanDecision = {
    response: ApprovalResponse;
    note?: string;
};
type InteractionResolution = {
    outcome: InteractionOutcome;
    decision?: HumanDecision;
    responseId?: string;
};
interface ApprovalRecord {
    kind: "approval";
    pending: PendingInteraction;
    call: RunToolInput;
    requester: SessionAuthContext;
    evaluation: EvaluatedApproval;
    generation: number;
    programTaskId?: string;
    resolution?: InteractionResolution;
}
export interface ClaimToolInput {
    interactionId: string;
    digest: string;
    auth: SessionAuthContext;
}
export type ClientToolResult = {
    output: JSONValue;
    error?: never;
} | {
    error: string;
    output?: never;
};
export type SubmitToolResultInput = ClaimToolInput & ClientToolResult;
export interface ClientToolReceipt {
    interactionId: string;
}
interface ClientToolRecord {
    kind: "client-tool";
    pending: PendingInteraction & {
        outputSchema: Record<string, unknown>;
        expiresAt: number;
    };
    requester: SessionAuthContext;
    claim?: string;
    result?: ClientToolResult;
    resolution?: InteractionResolution;
}
export interface RelayRecord {
    kind: "relay";
    pending: PendingInteraction;
    requester: SessionAuthContext;
    route: {
        admission: Pick<ChildAdmission, "binding" | "sequence" | "callId">;
        id: string;
    };
    resolution?: InteractionResolution;
    response?: {
        id: string;
        result?: "applied" | "refused";
        pending?: true;
    };
}
interface BudgetRecord {
    kind: "budget";
    pending: PendingInteraction;
    requester: SessionAuthContext;
    resolution?: InteractionResolution;
}
type InteractionRecord = ApprovalRecord | BudgetRecord | ClientToolRecord | RelayRecord;
type ReceiptRecord = [key: string, signature: string, receipt: RespondReceipt];
export interface InteractionCarry {
    memory: [key: string, outcome: ApprovalMemory[string]][];
    receipts: ReceiptRecord[];
}
export declare function identified(auth: SessionAuthContext | null | undefined): auth is SessionAuthContext;
export declare const principalTuple: (auth: SessionAuthContext) => readonly [string, string, string, string];
export declare function samePrincipal(left: SessionAuthContext | null | undefined, right: SessionAuthContext | null | undefined): boolean;
export declare function responseSignature(input: RespondInput): string;
export declare class Interactions {
    private readonly publish;
    private rows;
    private receipts;
    private remembered;
    private lockedRows;
    private activeDeliveries;
    private attempts;
    private clientToolBytes;
    constructor(publish: (event: SessionEvent) => void, restored?: InteractionCarry);
    isResponding(deliveryId: string): boolean;
    get busy(): boolean;
    resetTurn(): void;
    pending(auth?: SessionAuthContext | null): PendingInteraction[];
    approvalProgram(interactionId: string): string | undefined;
    memoryFor(key: string): {
        memory: ApprovalMemory;
        pending: string[];
    };
    carry(): InteractionCarry | undefined;
    open(args: {
        id: string;
        turnId: string;
        call: RunToolInput;
        requester: SessionAuthContext;
        evaluation: EvaluatedApproval;
        generation: number;
        expiresAt?: number;
        programTaskId?: string;
    }): ApprovalRecord;
    openBudget(id: string, turnId: string, requester: SessionAuthContext): BudgetRecord;
    relay(id: string): RelayRecord | undefined;
    openRelay(row: RelayRecord): boolean;
    closeRelays(taskId: string): void;
    private publishOpen;
    private checkClientBudget;
    reserveClient(input: JSONValue, outputSchema: Record<string, unknown>): void;
    openClient(args: {
        interactionId: string;
        turnId: string;
        call: Pick<RunToolInput, "callId" | "tool">;
        input: JSONValue;
        outputSchema: Record<string, unknown>;
        requester: SessionAuthContext;
        expiresAt: number;
    }, started: () => void): ClientToolRecord;
    private clientRow;
    validateClaim(input: ClaimToolInput, now: number, turnId: string | undefined): ClientToolRecord;
    claim(input: ClaimToolInput, now: number, turnId: string | undefined): ClientToolReceipt;
    validateResult(input: SubmitToolResultInput, now: number, turnId: string | undefined): {
        row: ClientToolRecord;
        result: ClientToolResult;
        bytes: number;
    };
    submitResult(input: SubmitToolResultInput, now: number, turnId: string | undefined): ClientToolReceipt;
    settle(row: InteractionRecord, outcome: InteractionOutcome, decision?: HumanDecision, responseId?: string): void;
    hasRelays(): boolean;
    closeApproval(id: string, outcome: "withdrawn" | "expired"): boolean;
    withdrawApprovals(): void;
    closeAll(outcome: "interrupted" | "withdrawn", closeRelay?: (route: RelayRecord["route"]) => void, keep?: (id: string) => boolean): void;
    validate(input: RespondInput, now: number): {
        signature: string;
        prior?: RespondReceipt;
        rows: (ApprovalRecord | BudgetRecord | RelayRecord)[];
    };
    private saveReceipt;
    acknowledgeRelay(row: RelayRecord, responseId: string | undefined, result: "applied" | "refused", settlement?: InteractionOutcome): void;
    respondRelay(input: RespondInput, row: RelayRecord, signature: string, responseId: string, send: () => Promise<boolean | "pending" | "undelivered">): Promise<RespondReceipt>;
    respond(input: RespondInput, now: () => number, authorize: (row: ApprovalRecord, response: ApprovalResponse) => Promise<void>, applied: (row: ApprovalRecord | BudgetRecord, response: ApprovalResponse) => void, forwardedResponseId?: string): Promise<RespondReceipt>;
}
