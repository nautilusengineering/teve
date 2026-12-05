export function principalIdentity(auth) {
    return [
        auth.authenticator,
        auth.issuer ?? "",
        auth.principalType,
        auth.principalId,
        auth.subject ?? "",
    ];
}
export function isAnonymousPrincipal(auth) {
    return auth.principalType === "anonymous";
}
export const ANONYMOUS_SESSION_AUTH_CONTEXT = {
    attributes: {},
    authenticator: "none",
    principalId: "anonymous",
    principalType: "anonymous",
};
