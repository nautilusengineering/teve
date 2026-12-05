export function extractVercelConnectMetadata(value) {
    if (value === null || typeof value !== "object")
        return undefined;
    const { connector, requirement } = value;
    if (typeof connector !== "string" || connector.length === 0)
        return undefined;
    const parsedRequirement = extractCredentialRequirement(requirement);
    return parsedRequirement === undefined
        ? { connector }
        : { connector, requirement: parsedRequirement };
}
function extractCredentialRequirement(value) {
    if (value === null || typeof value !== "object")
        return undefined;
    const { method, reference, service, subjectTypes } = value;
    if (typeof reference !== "string" ||
        reference.length === 0 ||
        typeof service !== "string" ||
        service.length === 0 ||
        !Array.isArray(subjectTypes) ||
        subjectTypes.length === 0 ||
        !subjectTypes.every((subjectType) => subjectType === "app" || subjectType === "user") ||
        (method !== undefined && (typeof method !== "string" || method.length === 0))) {
        return undefined;
    }
    const parsed = {
        reference,
        service,
        subjectTypes,
    };
    if (typeof method === "string")
        parsed.method = method;
    return parsed;
}
