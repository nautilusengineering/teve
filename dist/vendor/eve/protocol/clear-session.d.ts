import { z } from "zod";
export type ClearStatus = "accepted" | "no_active_session";
export type ClearResponse = {
    readonly ok: true;
    readonly sessionId: string;
    readonly status: "accepted";
} | {
    readonly ok: true;
    readonly status: "no_active_session";
};
export declare const ClearResponseSchema: z.ZodType<ClearResponse>;
