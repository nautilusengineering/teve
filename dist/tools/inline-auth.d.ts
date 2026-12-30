import { type ConnectionCaller } from "../connections/runtime.js";
import { type InlineAuthOutcome, type InlineAuthPhase } from "../tool-auth-ref.js";
import type { TokenResult, ToolAuthOptions, ToolAuthProvider } from "./auth.js";
type InlineAuthInput = {
    agent: string;
    tool: string;
    callId: string;
    revision: string;
    caller: ConnectionCaller;
    publicUrl?: string;
    interactive: boolean;
    claude: boolean;
    phase?: InlineAuthPhase;
    modelScope?: string;
};
export declare class PauseForAuthorization extends Error {
}
export declare class ModelAuthorizationUnavailable extends Error {
}
export declare function inlineToolAuthorization(input: InlineAuthInput): {
    getToken: (provider: ToolAuthProvider, options?: ToolAuthOptions) => Promise<TokenResult>;
    requireAuth: (provider: ToolAuthProvider, options?: ToolAuthOptions) => never;
    forget(provider: ToolAuthProvider): Promise<void>;
    interrupted(): Promise<{
        inlineAuth?: InlineAuthOutcome | undefined;
        error?: string | undefined;
    }>;
    redactError(error: unknown): unknown;
    pendingSecretSuffix(text: string): number;
    safeOutput(output: unknown): boolean;
};
export {};
