import { BlockList } from "node:net";
/**
 * Parsed runtime-owned IP allowlist.
 */
export interface RuntimeIpAllowList {
    readonly blockList: BlockList;
    readonly entries: readonly string[];
}
export declare function createRuntimeIpAllowList(entries: readonly string[]): RuntimeIpAllowList;
export declare function isRuntimeIpAllowed(address: string, allowList: RuntimeIpAllowList): boolean;
