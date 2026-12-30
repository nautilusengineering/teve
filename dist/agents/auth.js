import { getVercelOidcToken } from "@vercel/oidc";
import { VERCEL_TRUSTED_OIDC_IDP_TOKEN_HEADER } from "../vendor/eve/shared/vercel-oidc-header.js";
export function vercelOidc(options = {}) {
    return async () => {
        const token = await getVercelOidcToken(options);
        return { headers: { authorization: `Bearer ${token}`, [VERCEL_TRUSTED_OIDC_IDP_TOKEN_HEADER]: token } };
    };
}
const resolve = (value) => typeof value === "function" ? value() : value;
export function bearer(token) {
    return async () => ({ headers: { authorization: `Bearer ${await resolve(token)}` } });
}
export function httpBasic(input) {
    return async () => ({ headers: { authorization: `Basic ${btoa(`${input.username}:${await resolve(input.password)}`)}` } });
}
