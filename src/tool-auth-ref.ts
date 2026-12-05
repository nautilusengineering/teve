import type { CompletedSignIn, SignInOutcome, StartedSignIn } from "./connections/runtime.js";

export const INLINE_SIGN_IN_REQUIRED = "TeveInlineSignInRequired";
export const INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED = "TeveInlineSignInCallbackNameRequired";
export const INLINE_SIGN_IN_NONCE_PREFIX = "inline-";
export const INLINE_SIGN_IN_PREFIX = "teve__inline_";
export const SIGN_IN_CALLBACK_BYTES = 32 * 1024;

export interface InlineSignInRequest {
  name: string;
  revision: string;
  binding: string;
}

export type InlineAuthPhase =
  | { type: "start"; request: InlineSignInRequest; attemptId: string; nonce: string }
  | { type: "resume"; request: InlineSignInRequest; completed: CompletedSignIn };

export interface InlineAuthOutcome {
  request?: InlineSignInRequest;
  started?: StartedSignIn;
  signedIn?: SignInOutcome;
}
