import { z } from "zod";
export type CompactStatus = "accepted" | "no_active_session";
export type CompactResponse = {
    readonly ok: true;
    readonly sessionId: string;
    readonly status: "accepted";
} | {
    readonly ok: true;
    readonly status: "no_active_session";
};
export declare const CompactResponseSchema: z.ZodType<CompactResponse>;
