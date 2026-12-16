// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/reply.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { contentPhase } from "../protocol/session-events/catalog.js";
import { formatErrorHint } from "../../../sandbox/shims/logging.js";
export function replyTextOf(part) {
    if (part.kind !== "text" || contentPhase(part.phase) !== "reply")
        return undefined;
    return typeof part.value === "string" && part.value.length > 0 ? part.value : undefined;
}
export function errorHintOf(error) {
    return error === undefined ? {} : { details: { name: error.code }, message: error.message };
}
export function failureNotice(ending, scope, options) {
    if (ending.outcome !== "failed")
        return undefined;
    const [opening, next] = scope === "turn"
        ? [
            "I hit an error while handling your request",
            "Please try again, rephrase, or reach out if it keeps failing.",
        ]
        : [
            "This session could not recover from an error",
            scope.followUp ?? `Start a new ${scope.restart} to continue.`,
        ];
    const fixableHint = ending.error?.hint;
    if (ending.error !== undefined &&
        fixableHint !== undefined &&
        options?.formatFixable !== undefined) {
        return options.formatFixable({
            error: ending.error,
            hint: fixableHint,
            introduction: opening,
            ...(scope !== "turn" && { followUp: next }),
        });
    }
    const hint = formatErrorHint(errorHintOf(ending.error));
    const errorId = ending.error?.id;
    const errorIdLine = errorId
        ? (options?.formatErrorId?.(errorId) ?? `Error id: ${errorId}`)
        : undefined;
    return [`${opening}${hint}.`, next, ...(errorIdLine ? [errorIdLine] : [])].join("\n\n");
}
