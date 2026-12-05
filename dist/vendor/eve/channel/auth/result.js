const IDENTITY_KEYS = Object.keys({
    attributes: true,
    authenticator: true,
    issuer: true,
    principalId: true,
    principalType: true,
    subject: true,
});
export function sessionAuthFromResult(result) {
    const identity = {};
    for (const key of IDENTITY_KEYS) {
        if (result[key] !== undefined)
            identity[key] = result[key];
    }
    return identity;
}
