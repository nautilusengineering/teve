export function isSandboxPreparedArtifact(value) {
    if (value === null ||
        typeof value === "boolean" ||
        typeof value === "number" ||
        typeof value === "string") {
        return true;
    }
    if (Array.isArray(value))
        return value.every(isSandboxPreparedArtifact);
    return (typeof value === "object" &&
        value !== null &&
        Object.values(value).every(isSandboxPreparedArtifact));
}
