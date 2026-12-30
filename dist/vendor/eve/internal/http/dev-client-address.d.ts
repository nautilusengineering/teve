import type { EventEmitter } from "node:events";
import type { IncomingHttpHeaders } from "node:http";
export declare const DEVELOPMENT_CLIENT_ADDRESS_HEADER = "x-eve-dev-client-address";
export declare const DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER = "x-eve-dev-client-address-signature";
export declare const DEVELOPMENT_PROXY_PEER_HEADER = "x-eve-dev-proxy-peer";
export declare function markEveDevHttpServer(server: object): void;
export declare function isEveDevHttpServer(server: object): boolean;
export declare function resolveDevelopmentClientAddress(headers: IncomingHttpHeaders, peer: string | undefined): string | undefined;
export declare function stampDevelopmentProxyPeerHeader(req: {
    readonly headers: IncomingHttpHeaders;
    readonly rawHeaders?: string[];
    readonly socket?: {
        readonly remoteAddress?: string;
    } | null;
}): void;
export declare function attachDevelopmentProxyPeerHeader(server: EventEmitter): () => void;
export declare function stampDevelopmentClientAddress(headers: Headers | IncomingHttpHeaders, address: string | undefined, secret: string | undefined): void;
export declare function readTrustedDevelopmentClientAddress(headers: Headers, secret: string | undefined): string | undefined;
export declare function readTrustedDevelopmentPeer(headers: Headers): "local" | "remote" | undefined;
export declare function isLocalMachineAddress(address: string): boolean;
export declare function isTrustedDevelopmentClientAddress(address: string, signature: string, secret: string | undefined): boolean;
export declare function timingSafeEqualStrings(a: string, b: string): boolean;
