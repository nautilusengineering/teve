import type { OutboundAuthFn } from "../define.js";
import type { TokenValue } from "../vendor/eve/client/types.js";
export type { OutboundAuthFn } from "../define.js";
export interface VercelOidcOptions {
    readonly expirationBufferMs?: number;
    readonly project?: string;
    readonly team?: string;
}
export declare function vercelOidc(options?: VercelOidcOptions): OutboundAuthFn;
export declare function bearer(token: TokenValue): OutboundAuthFn;
export declare function httpBasic(input: {
    readonly username: string;
    readonly password: TokenValue;
}): OutboundAuthFn;
