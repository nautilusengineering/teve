// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/internal/session-history.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { getKnownByteLength } from "../attachments/data.js";
import { describeFilePart } from "../attachments/file-part.js";
import { hasInternalRefScheme } from "../attachments/url-refs.js";
import { isObject } from "../shared/guards.js";
import { checkJsonBounds } from "../shared/json-bounds.js";
import { parseJsonObject, parseJsonValue } from "../shared/json.js";
import { InvalidSessionHistoryError, } from "../shared/session-history.js";
const HISTORY_FIELDS = ["id", "role", "text", "parts"];
const TEXT_PART_FIELDS = ["type", "text"];
const FILE_PART_FIELDS = ["type", "mediaType", "filename", "data"];
const TOOL_PART_FIELDS = ["type", "name", "input", "output", "error"];
const HISTORY_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/u;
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
        rejectUnknownFields(entry, at, HISTORY_FIELDS);
        const { id, parts, role, text } = entry;
        if (role !== "user" && role !== "assistant") {
            throw new InvalidSessionHistoryError(`${at}.role must be "user" or "assistant".`);
        }
        const validatedId = validateId(id, ids, at);
        if ((text === undefined) === (parts === undefined)) {
            throw new InvalidSessionHistoryError(`${at} must have exactly one of text or parts.`);
        }
        const base = validatedId === undefined ? {} : { id: validatedId };
        if (text !== undefined) {
            if (typeof text !== "string" || text.trim().length === 0) {
                throw new InvalidSessionHistoryError(`${at}.text must be a non-empty string.`);
            }
            return { ...base, role, text };
        }
        return role === "user"
            ? { ...base, parts: validateParts(parts, "user", `${at}.parts`), role }
            : { ...base, parts: validateParts(parts, "assistant", `${at}.parts`), role };
    });
}
export function toImportedHistoryMessages(history) {
    return history.map((message) => {
        const base = message.id === undefined ? { role: message.role } : { id: message.id, role: message.role };
        if (message.text !== undefined)
            return { ...base, text: message.text };
        const text = message.parts
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("\n");
        const parts = message.parts.map((part) => part.type === "file"
            ? { type: "file", ...describeFilePart(part.data, part.mediaType, part.filename) }
            : part);
        return { ...base, parts, text };
    });
}
function validateId(id, ids, at) {
    if (id === undefined)
        return undefined;
    if (typeof id !== "string" || id.length === 0) {
        throw new InvalidSessionHistoryError(`${at}.id must be a non-empty string.`);
    }
    if (ids.has(id))
        throw new InvalidSessionHistoryError(`${at}.id "${id}" is not unique.`);
    ids.add(id);
    return id;
}
function validateParts(parts, role, at) {
    if (!Array.isArray(parts) || parts.length === 0) {
        throw new InvalidSessionHistoryError(`${at} must be a non-empty array.`);
    }
    return parts.map((part, index) => {
        const partAt = `${at}[${index}]`;
        if (!isObject(part))
            throw new InvalidSessionHistoryError(`${partAt} must be an object.`);
        if (part.type === "text")
            return validateTextPart(part, partAt);
        if (part.type === "file") {
            if (role === "assistant") {
                throw new InvalidSessionHistoryError(`${partAt} with type "file" is only accepted on a user message.`);
            }
            return validateFilePart(part, partAt);
        }
        if (part.type === "tool") {
            if (role === "user") {
                throw new InvalidSessionHistoryError(`${partAt} with type "tool" is only accepted on an assistant message.`);
            }
            return validateToolPart(part, partAt);
        }
        throw new InvalidSessionHistoryError(role === "user"
            ? `${partAt}.type must be "text" or "file".`
            : `${partAt}.type must be "text" or "tool".`);
    });
}
function validateTextPart(part, at) {
    rejectUnknownFields(part, at, TEXT_PART_FIELDS);
    if (typeof part.text !== "string" || part.text.trim().length === 0) {
        throw new InvalidSessionHistoryError(`${at}.text must be a non-empty string.`);
    }
    return { text: part.text, type: "text" };
}
function validateFilePart(part, at) {
    rejectUnknownFields(part, at, FILE_PART_FIELDS);
    const { data, filename, mediaType } = part;
    if (typeof mediaType !== "string" || mediaType.trim().length === 0) {
        throw new InvalidSessionHistoryError(`${at}.mediaType must be a non-empty string.`);
    }
    if (filename !== undefined && (typeof filename !== "string" || filename.trim().length === 0)) {
        throw new InvalidSessionHistoryError(`${at}.filename must be a non-empty string.`);
    }
    const validatedData = validateFileData(data, `${at}.data`);
    return filename === undefined
        ? { data: validatedData, mediaType, type: "file" }
        : { data: validatedData, filename, mediaType, type: "file" };
}
function validateFileData(data, at) {
    if (typeof data === "string") {
        const trimmed = data.trim();
        if (trimmed.length === 0) {
            throw new InvalidSessionHistoryError(`${at} must be a non-empty string.`);
        }
        if (hasInternalRefScheme(trimmed)) {
            throw new InvalidSessionHistoryError(`${at} must not use a framework-internal ref scheme.`);
        }
        if (getKnownByteLength(trimmed) === 0) {
            throw new InvalidSessionHistoryError(`${at} must be non-empty.`);
        }
        return trimmed;
    }
    if (data instanceof URL) {
        if (hasInternalRefScheme(data.href)) {
            throw new InvalidSessionHistoryError(`${at} must not use a framework-internal ref scheme.`);
        }
        if (getKnownByteLength(data) === 0) {
            throw new InvalidSessionHistoryError(`${at} must be non-empty.`);
        }
        return data;
    }
    if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        if (data.byteLength === 0) {
            throw new InvalidSessionHistoryError(`${at} must be non-empty.`);
        }
        return data;
    }
    throw new InvalidSessionHistoryError(`${at} must be a non-empty string, URL, Uint8Array, or ArrayBuffer.`);
}
function validateToolPart(part, at) {
    rejectUnknownFields(part, at, TOOL_PART_FIELDS);
    const { error, input, name, output } = part;
    if (typeof name !== "string" || !HISTORY_TOOL_NAME_PATTERN.test(name)) {
        throw new InvalidSessionHistoryError(`${at}.name must be 1 to 64 ASCII letters, digits, underscores, or dashes.`);
    }
    if ((output === undefined) === (error === undefined)) {
        throw new InvalidSessionHistoryError(`${at} must have exactly one of output or error.`);
    }
    const normalizedInput = input === undefined ? undefined : parseHistoryJson(input, "object", `${at}.input`);
    const base = normalizedInput === undefined
        ? { name, type: "tool" }
        : { input: normalizedInput, name, type: "tool" };
    if (error === undefined) {
        return { ...base, output: parseHistoryJson(output, "value", `${at}.output`) };
    }
    if (typeof error !== "string" || error.trim().length === 0) {
        throw new InvalidSessionHistoryError(`${at}.error must be a non-empty string.`);
    }
    return { ...base, error };
}
function parseHistoryJson(value, kind, at) {
    let normalized;
    try {
        normalized = kind === "object" ? parseJsonObject(value) : parseJsonValue(value);
    }
    catch {
        throw new InvalidSessionHistoryError(`${at} must be a JSON ${kind}.`);
    }
    if (checkJsonBounds(normalized) === "prototype") {
        throw new InvalidSessionHistoryError(`${at} cannot contain prototype keys.`);
    }
    return normalized;
}
function rejectUnknownFields(entry, at, fields) {
    const unknown = Object.keys(entry).filter((key) => !fields.includes(key) && entry[key] !== undefined);
    if (unknown.length === 0)
        return;
    const names = unknown
        .slice(0, 8)
        .sort()
        .map((key) => JSON.stringify(key.length > 128 ? `${key.slice(0, 128)}…` : key));
    const omitted = unknown.length > 8 ? " (and more)" : "";
    throw new InvalidSessionHistoryError(`${at} has unknown field${unknown.length === 1 ? "" : "s"} ${names.join(", ")}${omitted}. ` +
        `Accepted fields: ${fields.join(", ")}.`);
}
