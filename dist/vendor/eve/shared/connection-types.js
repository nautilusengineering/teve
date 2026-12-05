/**
 * Interactive authorization strategy with type-safe state flowing from
 * {@link InteractiveAuthorizationDefinition.startAuthorization} to
 * {@link InteractiveAuthorizationDefinition.completeAuthorization}.
 *
 * Defaults `principalType` to `"user"` (the only valid value in v1).
 *
 * Pass the `Resume` type argument explicitly (e.g.
 * `defineInteractiveAuthorization<{ verifier: string }>(...)`) to type the
 * value carried from `startAuthorization` to `completeAuthorization`. It
 * defaults to `never`, so when omitted no `resume` value can be returned.
 *
 * @example
 * ```ts
 * defineInteractiveAuthorization<{ verifier: string }>({
 *   getToken: async ({ principal }) => ({ token: cached }),
 *   startAuthorization: async ({ principal, callbackUrl }) => ({
 *     challenge: { url: `https://idp.example/auth?redirect=${callbackUrl}` },
 *     resume: { verifier: pkceVerifier },
 *   }),
 *   completeAuthorization: async ({ principal, resume, callback }) => {
 *     // resume is typed as { verifier: string } | undefined
 *     const token = await exchange(resume!.verifier, callback.params.code);
 *     return { token };
 *   },
 * })
 * ```
 */
export function defineInteractiveAuthorization(definition) {
    return { ...definition, principalType: "user" };
}
export function supportsInteractiveAuthorization(authorization) {
    return authorization?.startAuthorization !== undefined;
}
