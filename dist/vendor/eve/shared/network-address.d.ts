import { z } from "zod";
export declare const httpServerUrlSchema: z.ZodURL;
export declare function isLoopbackHostname(hostname: string): boolean;
export declare function isLoopbackServerUrl(urlText: string): boolean;
export declare function isReservedIpAddress(host: string): boolean;
export declare function isPrivateOrReservedIpAddress(host: string): boolean;
export declare function isBlockedDestinationHost(host: string, options: {
    readonly allowLoopback: boolean;
}): boolean;
