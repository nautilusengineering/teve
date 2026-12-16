import type { SessionView } from "../protocol/session-projection/tables.js";
import type { InteractionOutcome, InteractionSettledData } from "../protocol/session-events/families/interaction.js";
export interface SignIn {
    readonly interactionId: string;
    readonly name: string;
    readonly displayName: string;
    readonly url?: string;
    readonly userCode?: string;
    readonly instructions?: string;
    readonly principalId?: string;
    readonly responseId?: string;
    readonly turnId?: string;
    readonly waitsOn?: string;
}
export declare function signInOf(view: SessionView, interactionId: string): SignIn | undefined;
export declare function signInChallengeText(signIn: SignIn): string;
export declare function signInEndedText(input: {
    readonly displayName: string;
    readonly outcome: InteractionOutcome;
    readonly reason?: string;
}): string;
export interface SignInSurface {
    readonly private: boolean;
    postChallenge(signIn: SignIn): Promise<string | undefined>;
    deliverPrivately?(signIn: SignIn): Promise<boolean>;
    post(text: string): Promise<string | undefined>;
    postStatus?(signIn: SignIn, delivered: boolean, alreadyPosted?: boolean): Promise<string | undefined>;
    edit?(messageId: string, text: string): Promise<void>;
    typing?(status: string): Promise<void>;
    readonly posted: {
        get(name: string): string | undefined;
        set(name: string, messageId: string | undefined): void;
    };
    readonly formatEnded?: (signIn: SignIn, data: InteractionSettledData) => string;
    readonly includeResponders?: boolean;
    readonly postUnrecordedEnding?: boolean;
    settlePrivate?(signIn: SignIn, text: string): Promise<void>;
}
export declare function showSignInPrompt(signIn: SignIn, surface: SignInSurface): Promise<void>;
export declare function showSignIn(view: SessionView, interactionId: string, surface: SignInSurface): Promise<void>;
export declare function settleSignInPrompt(signIn: SignIn, data: InteractionSettledData, surface: SignInSurface): Promise<void>;
export declare function settleSignIn(view: SessionView, data: InteractionSettledData, surface: SignInSurface): Promise<void>;
export declare function postedIn<K extends string>(state: {
    [P in K]?: Record<string, string> | undefined;
}, key: K): SignInSurface["posted"];
