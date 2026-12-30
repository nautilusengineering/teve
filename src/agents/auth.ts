import { getVercelOidcToken } from "@vercel/oidc";
import type { OutboundAuthFn } from "../define.js";
import type { TokenValue } from "../vendor/eve/client/types.js";
import { VERCEL_TRUSTED_OIDC_IDP_TOKEN_HEADER } from "../vendor/eve/shared/vercel-oidc-header.js";

export type { OutboundAuthFn } from "../define.js";

export interface VercelOidcOptions {
  readonly expirationBufferMs?: number;
  readonly project?: string;
  readonly team?: string;
}

export function vercelOidc(options: VercelOidcOptions = {}): OutboundAuthFn {
  return async () => {
    const token = await getVercelOidcToken(options);
    return { headers: { authorization: `Bearer ${token}`, [VERCEL_TRUSTED_OIDC_IDP_TOKEN_HEADER]: token } };
  };
}

const resolve = (value: TokenValue) => typeof value === "function" ? value() : value;

export function bearer(token: TokenValue): OutboundAuthFn {
  return async () => ({ headers: { authorization: `Bearer ${await resolve(token)}` } });
}

export function httpBasic(input: { readonly username: string; readonly password: TokenValue }): OutboundAuthFn {
  return async () => ({ headers: { authorization: `Basic ${btoa(`${input.username}:${await resolve(input.password)}`)}` } });
}
