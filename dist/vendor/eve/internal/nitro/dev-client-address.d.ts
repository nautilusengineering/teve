import type { IncomingHttpHeaders } from "node:http";
export declare const DEVELOPMENT_CLIENT_ADDRESS_HEADER = "x-eve-dev-client-address";
export declare const DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER = "x-eve-dev-client-address-signature";
export declare function stampDevelopmentClientAddress(headers: Headers | IncomingHttpHeaders, address: string | undefined, secret: string | undefined): void;
export declare function readTrustedDevelopmentClientAddress(headers: Headers, secret: string | undefined): string | undefined;
export declare function readTrustedDevelopmentPeer(headers: Headers): "local" | "remote" | undefined;
export declare function isLocalMachineAddress(address: string): boolean;
export declare function isTrustedDevelopmentClientAddress(address: string, signature: string, secret: string | undefined): boolean;
export declare function timingSafeEqualStrings(a: string, b: string): boolean;
