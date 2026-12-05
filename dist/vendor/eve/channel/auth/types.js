export function createRuntimeSessionAuthContext(principal) {
    return {
        attributes: principal.attributes,
        authenticator: principal.authenticator,
        issuer: principal.issuer,
        principalId: principal.principalId,
        principalType: principal.principalType,
        subject: principal.subject,
    };
}
