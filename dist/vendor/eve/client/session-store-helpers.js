// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/session-store-helpers.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { interaction } from "../protocol/session-projection/public-view.js";
export function assertAnswerable(input, conversation) {
    for (const { interactionId } of input.answers ?? []) {
        const status = interaction(conversation.view, interactionId)?.status;
        if (status !== undefined && status !== "open") {
            throw new Error(`Input request ${interactionId} was already answered.`);
        }
    }
}
export function assertExclusiveTurnInput(input) {
    if ((input.message !== undefined) === (input.answers !== undefined)) {
        throw new Error("A turn requires exactly one of message or answers.");
    }
}
export function summarizeMessage(message) {
    if (typeof message === "string")
        return message;
    return message
        .flatMap((part) => part.type === "text"
        ? [part.text]
        : part.type === "file"
            ? [part.filename ? `[file: ${part.filename}]` : "[file]"]
            : [])
        .join("\n");
}
export function isAbortError(error) {
    return error instanceof Error && error.name === "AbortError";
}
