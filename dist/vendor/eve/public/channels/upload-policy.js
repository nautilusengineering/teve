import { getKnownByteLength } from "../../internal/attachments/data.js";
export const DEFAULT_UPLOAD_POLICY = Object.freeze({
    allowedMediaTypes: "*",
    maxBytes: 25 * 1024 * 1024,
});
export function mergeUploadPolicy(override, base = DEFAULT_UPLOAD_POLICY) {
    if (override === "disabled")
        return "disabled";
    if (override === undefined)
        return base;
    const maxBytes = override.maxBytes ?? base.maxBytes;
    const allowedMediaTypes = override.allowedMediaTypes ?? base.allowedMediaTypes;
    if (maxBytes < 0 || !Number.isFinite(maxBytes)) {
        throw new RangeError(`UploadPolicy.maxBytes must be a non-negative finite number. Received: ${String(maxBytes)}.`);
    }
    return { allowedMediaTypes, maxBytes };
}
export function isUploadsDisabled(policy) {
    if (policy === "disabled")
        return true;
    if (policy.maxBytes === 0)
        return true;
    if (Array.isArray(policy.allowedMediaTypes) && policy.allowedMediaTypes.length === 0)
        return true;
    return false;
}
export function isMediaTypeAllowed(mediaType, policy) {
    if (policy === "disabled")
        return false;
    if (policy.allowedMediaTypes === "*") {
        return true;
    }
    const normalized = mediaType.toLowerCase();
    for (const pattern of policy.allowedMediaTypes) {
        const normalizedPattern = pattern.toLowerCase();
        if (normalizedPattern === normalized) {
            return true;
        }
        if (normalizedPattern.endsWith("/*")) {
            const prefix = normalizedPattern.slice(0, -1);
            if (normalized.startsWith(prefix)) {
                return true;
            }
        }
    }
    return false;
}
export function evaluateFilePart(part, policy) {
    if (policy === "disabled" || !isMediaTypeAllowed(part.mediaType, policy)) {
        const allowedMediaTypes = policy === "disabled" || policy.allowedMediaTypes === "*"
            ? []
            : [...policy.allowedMediaTypes];
        const violation = {
            allowedMediaTypes,
            kind: "disallowed-media-type",
            mediaType: part.mediaType,
        };
        if (part.filename !== undefined) {
            return { ...violation, filename: part.filename };
        }
        return violation;
    }
    const byteLength = getKnownByteLength(part.data);
    if (byteLength !== null && byteLength > policy.maxBytes) {
        const violation = {
            byteLength,
            kind: "too-large",
            limit: policy.maxBytes,
            mediaType: part.mediaType,
        };
        if (part.filename !== undefined) {
            return { ...violation, filename: part.filename };
        }
        return violation;
    }
    return null;
}
export function collectUploadPolicyViolations(content, policy) {
    if (typeof content === "string") {
        return [];
    }
    const violations = [];
    for (const part of content) {
        if (part.type !== "file") {
            continue;
        }
        const violation = evaluateFilePart(part, policy);
        if (violation !== null) {
            violations.push(violation);
        }
    }
    return violations;
}
export function formatUploadPolicyViolation(violation) {
    const fileLabel = violation.filename ?? violation.mediaType;
    if (violation.kind === "too-large") {
        return `${fileLabel} (${violation.byteLength} bytes) exceeds the ${violation.limit}-byte upload limit.`;
    }
    const allowed = violation.allowedMediaTypes.length > 0
        ? ` Allowed: ${violation.allowedMediaTypes.join(", ")}.`
        : "";
    return `${fileLabel} has media type "${violation.mediaType}" which is not allowed by this route.${allowed}`;
}
