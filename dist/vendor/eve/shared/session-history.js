// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/session-history.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isObject } from "./guards.js";
/** Thrown when `history` passed to a send does not satisfy the seeding contract. */
export class InvalidSessionHistoryError extends Error {
    name = "InvalidSessionHistoryError";
}
const HISTORY_FIELDS = ["id", "role", "text"];
export function validateSessionHistory(history) {
    if (history === undefined)
        return undefined;
    if (!Array.isArray(history)) {
        throw new InvalidSessionHistoryError("history must be an array of messages.");
    }
    const ids = new Set();
    return history.map((entry, index) => {
        const at = `history[${index}]`;
        if (!isObject(entry))
            throw new InvalidSessionHistoryError(`${at} must be an object.`);
        rejectUnknownFields(entry, at);
        const { id, role, text } = entry;
        if (role !== "user" && role !== "assistant") {
            throw new InvalidSessionHistoryError(`${at}.role must be "user" or "assistant".`);
        }
        if (typeof text !== "string" || text.trim().length === 0) {
            throw new InvalidSessionHistoryError(`${at}.text must be a non-empty string.`);
        }
        const message = { role, text };
        if (id === undefined)
            return message;
        if (typeof id !== "string" || id.length === 0) {
            throw new InvalidSessionHistoryError(`${at}.id must be a non-empty string.`);
        }
        if (ids.has(id))
            throw new InvalidSessionHistoryError(`${at}.id "${id}" is not unique.`);
        ids.add(id);
        return { ...message, id };
    });
}
function rejectUnknownFields(entry, at) {
    const unknown = Object.keys(entry).filter((key) => !HISTORY_FIELDS.includes(key) && entry[key] !== undefined);
    if (unknown.length === 0)
        return;
    const names = unknown
        .slice(0, 8)
        .sort()
        .map((key) => JSON.stringify(key.length > 128 ? `${key.slice(0, 128)}…` : key));
    const omitted = unknown.length > 8 ? " (and more)" : "";
    throw new InvalidSessionHistoryError(`${at} has unknown field${unknown.length === 1 ? "" : "s"} ${names.join(", ")}${omitted}. ` +
        `Accepted fields: ${HISTORY_FIELDS.join(", ")}.`);
}
