// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/sign-in.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { interactionOwner } from "../protocol/session-projection/selectors.js";
import { signInEnding } from "../protocol/session-projection/ui-selectors.js";
import { displayProperName } from "../protocol/session-projection/display-name.js";
export function signInOf(view, interactionId) {
    const row = view.interactions[interactionId];
    if (row === undefined || row.request.kind !== "sign-in")
        return undefined;
    const challenge = row.request.signIn;
    const name = challenge?.name ?? interactionId;
    const principalId = row.audience?.principalIds[0];
    const turnId = interactionOwner(view, row).turnId;
    return {
        displayName: challenge?.displayName ?? displayProperName(name),
        interactionId,
        name,
        ...(challenge?.url !== undefined && { url: challenge.url }),
        ...(challenge?.userCode !== undefined && { userCode: challenge.userCode }),
        ...(challenge?.instructions !== undefined && { instructions: challenge.instructions }),
        ...(principalId !== undefined && { principalId }),
        ...("responseId" in row.subject && { responseId: row.subject.responseId }),
        ...(turnId !== undefined && { turnId }),
        ...(challenge?.waitsOn !== undefined && { waitsOn: challenge.waitsOn }),
    };
}
export function signInChallengeText(signIn) {
    return [
        `Authorization required for ${signIn.displayName}.`,
        signIn.instructions,
        signIn.userCode === undefined ? undefined : `Code: ${signIn.userCode}`,
        signIn.url,
    ]
        .filter((part) => part !== undefined && part.length > 0)
        .join("\n\n");
}
export function signInEndedText(input) {
    if (input.outcome === "accepted")
        return `${input.displayName} connected.`;
    const ending = signInEnding(input.outcome);
    if (input.outcome === "declined" || ending === "cancelled") {
        return `${input.displayName} sign-in cancelled.`;
    }
    const reason = input.reason === undefined ? "" : ` (${input.reason})`;
    return `${input.displayName} sign-in ${ending}${reason}.`;
}
export async function showSignInPrompt(signIn, surface) {
    if (signIn.waitsOn !== undefined)
        return;
    if (signIn.responseId !== undefined && surface.includeResponders !== true)
        return;
    const alreadyPosted = signIn.responseId === undefined && surface.posted.get(signIn.name) !== undefined;
    if (alreadyPosted && surface.includeResponders !== true)
        return;
    let posted;
    if (surface.private) {
        posted = await surface.postChallenge(signIn);
    }
    else {
        const delivered = (await surface.deliverPrivately?.(signIn)) === true;
        posted =
            surface.postStatus === undefined
                ? alreadyPosted
                    ? undefined
                    : await surface.post(delivered
                        ? `Authorization required for ${signIn.displayName}. I sent you the sign-in details privately.`
                        : `Authorization required for ${signIn.displayName}. Continue in a direct message with this agent.`)
                : await surface.postStatus(signIn, delivered, alreadyPosted);
    }
    if (signIn.responseId === undefined && !alreadyPosted) {
        const record = posted ?? (surface.postUnrecordedEnding === false ? undefined : "");
        if (record !== undefined)
            surface.posted.set(signIn.name, record);
    }
}
export async function showSignIn(view, interactionId, surface) {
    const signIn = signInOf(view, interactionId);
    if (signIn === undefined)
        return;
    await showSignInPrompt(signIn, surface);
}
export async function settleSignInPrompt(signIn, data, surface) {
    if (signIn.waitsOn !== undefined)
        return;
    if (signIn.responseId !== undefined && surface.includeResponders !== true)
        return;
    const text = surface.formatEnded?.(signIn, data) ??
        signInEndedText({ ...signIn, outcome: data.outcome, reason: data.reason });
    if (data.outcome === "accepted" &&
        signIn.responseId === undefined &&
        surface.settlePrivate !== undefined) {
        await surface.typing?.(`Connected to ${signIn.displayName}. Resuming...`);
    }
    await surface.settlePrivate?.(signIn, text);
    const posted = signIn.responseId === undefined ? surface.posted.get(signIn.name) : undefined;
    if (posted === undefined)
        return;
    surface.posted.set(signIn.name, undefined);
    if (posted !== "" && surface.edit !== undefined)
        await surface.edit(posted, text);
    else if (surface.postUnrecordedEnding !== false)
        await surface.post(text);
    if (data.outcome === "accepted" && surface.settlePrivate === undefined) {
        await surface.typing?.("Connected. Resuming...");
    }
}
export async function settleSignIn(view, data, surface) {
    const signIn = signInOf(view, data.interactionId);
    if (signIn === undefined)
        return;
    await settleSignInPrompt(signIn, data, surface);
}
export function postedIn(state, key) {
    return {
        get: (name) => state[key]?.[name],
        set(name, messageId) {
            const { [name]: _previous, ...rest } = state[key] ?? {};
            state[key] =
                messageId === undefined ? rest : { ...rest, [name]: messageId };
        },
    };
}
