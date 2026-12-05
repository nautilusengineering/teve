// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/input.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming } from "../protocol/session-events/common.js";
export const answerSchema = conforming()(z
    .object({
    interactionId: z.string(),
    optionId: z.string().optional(),
    text: z.string().optional(),
})
    .strict());
/** Parses one answer and preserves schema validation in its static type. */
export function parseAnswer(value) {
    return answerSchema.parse(value);
}
/** Parses answer arrays whose element types were widened before delivery. */
export function parseAnswers(value) {
    return answerSchema
        .array()
        .parse(value)
        .map((answer) => answer);
}
/** Returns true when a value matches the answer contract. */
export function isAnswer(value) {
    return z.validate(answerSchema, value);
}
export { APPROVE_OPTION_ID, DENY_OPTION_ID } from "../protocol/interaction-options.js";
