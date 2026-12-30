import { getToken } from "@vercel/connect";
import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
import extension from "../extension.js";
type ExtensionConfig = typeof extension.config;
type GetToken = typeof getToken;
export declare function authenticateTurn(config: ExtensionConfig, getSandbox: () => Promise<SandboxSession>, getConnectToken?: GetToken): Promise<void>;
export {};
