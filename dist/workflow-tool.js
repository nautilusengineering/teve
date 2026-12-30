import { z } from "zod";
import { utf8Length } from "./shared.js";
export const WORKFLOW_TOOL_MAX_ENTRIES = 64;
export const WORKFLOW_TOOL_MAX_BYTES = 64 * 1024;
export const WORKFLOW_TOOL_MAX_HISTORY_BYTES = 1024 * 1024;
const nonBlank = (label) => z.string({ error: `${label} must be a non-empty string.` }).refine((s) => s.trim() !== "", `${label} must be a non-empty string.`);
const toolQuestionSchema = z.object({
    prompt: nonBlank("ctx.ask(question): prompt"),
    title: z.string({ error: "ctx.ask(question): title must be a string." }).optional(),
    display: z.enum(["confirmation", "select", "text"], { error: 'ctx.ask(question): display must be "confirmation", "select", or "text".' }).optional(),
    allowFreeform: z.boolean({ error: "ctx.ask(question): allowFreeform must be a boolean." }).optional(),
    options: z.array(z.object({
        id: nonBlank("ctx.ask(question): option id"),
        label: nonBlank("ctx.ask(question): option label"),
        description: z.string({ error: "ctx.ask(question): option description must be a string." }).optional(),
        style: z.enum(["primary", "danger", "default"], { error: 'ctx.ask(question): option style must be "primary", "danger", or "default".' }).optional(),
    }), { error: "ctx.ask(question): options must be a non-empty array when provided." })
        .min(1, "ctx.ask(question): options must be a non-empty array when provided.")
        .refine((list) => new Set(list.map(({ id }) => id)).size === list.length, "ctx.ask(question): duplicate option id.")
        .optional(),
    initialOptionId: nonBlank("ctx.ask(question): initialOptionId").optional(),
}).refine((q) => q.display !== "select" || q.initialOptionId === undefined || (q.options ?? []).some(({ id }) => id === q.initialOptionId), "ctx.ask(question): initialOptionId does not match any option.");
export function validateToolQuestion(value) {
    const parsed = toolQuestionSchema.safeParse(value);
    if (!parsed.success)
        throw new Error(parsed.error.issues[0]?.message ?? "ctx.ask(question) received an invalid question.");
    return parsed.data;
}
export function normalizeJournalJson(value, label) {
    if (value === undefined)
        return null;
    let serialized;
    try {
        serialized = JSON.stringify(value);
    }
    catch {
    }
    if (serialized === undefined)
        throw new Error(`${label} must be JSON-serializable.`);
    return JSON.parse(serialized);
}
export function workflowToolJournalBytes(entries) {
    return utf8Length(JSON.stringify(entries));
}
export function assertWorkflowToolBudget(entries, cumulativeBytes) {
    if (entries.length > WORKFLOW_TOOL_MAX_ENTRIES) {
        throw new Error(`Workflow tool exceeded its limit of ${WORKFLOW_TOOL_MAX_ENTRIES} durable steps and interactions.`);
    }
    const bytes = workflowToolJournalBytes(entries);
    if (bytes > WORKFLOW_TOOL_MAX_BYTES) {
        throw new Error(`Workflow tool journal exceeded its ${WORKFLOW_TOOL_MAX_BYTES / 1024} KiB state limit.`);
    }
    if (cumulativeBytes !== undefined && cumulativeBytes > WORKFLOW_TOOL_MAX_HISTORY_BYTES) {
        throw new Error(`Workflow tool exceeded its ${WORKFLOW_TOOL_MAX_HISTORY_BYTES / 1024} KiB cumulative history limit.`);
    }
    return bytes;
}
