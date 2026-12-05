import type { CompletedSignIn, SignInOutcome, StartedSignIn } from "./connections/runtime.js";
export declare const INLINE_SIGN_IN_REQUIRED = "TeveInlineSignInRequired";
export declare const INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED = "TeveInlineSignInCallbackNameRequired";
export declare const INLINE_SIGN_IN_NONCE_PREFIX = "inline-";
export declare const INLINE_SIGN_IN_PREFIX = "teve__inline_";
export declare const SIGN_IN_CALLBACK_BYTES: number;
export interface InlineSignInRequest {
    name: string;
    revision: string;
    binding: string;
}
export type InlineAuthPhase = {
    type: "start";
    request: InlineSignInRequest;
    attemptId: string;
    nonce: string;
} | {
    type: "resume";
    request: InlineSignInRequest;
    completed: CompletedSignIn;
};
export interface InlineAuthOutcome {
    request?: InlineSignInRequest;
    started?: StartedSignIn;
    signedIn?: SignInOutcome;
}
