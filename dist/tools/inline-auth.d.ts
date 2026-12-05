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
};
export declare function inlineToolAuthorization(input: InlineAuthInput): {
    getToken: (provider: ToolAuthProvider, options?: ToolAuthOptions) => Promise<TokenResult>;
    requireAuth: (provider: ToolAuthProvider, options?: ToolAuthOptions) => never;
    interrupted(): Promise<{
        inlineAuth?: InlineAuthOutcome | undefined;
        error?: string | undefined;
    }>;
    redactError(error: unknown): unknown;
    safeOutput(output: unknown): boolean;
};
export {};
