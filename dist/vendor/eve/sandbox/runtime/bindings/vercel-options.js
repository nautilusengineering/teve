const VERCEL_SANDBOX_TAG_LIMIT = 5;
export function resolveVercelSandboxTags(userTags, eveTags) {
    const tags = {};
    if (userTags !== undefined) {
        for (const [key, value] of Object.entries(userTags)) {
            tags[key] = value;
        }
    }
    if (eveTags !== undefined) {
        for (const [key, value] of Object.entries(eveTags)) {
            tags[key] = value;
        }
    }
    const count = Object.keys(tags).length;
    if (count === 0)
        return undefined;
    if (count > VERCEL_SANDBOX_TAG_LIMIT) {
        throw new Error(`Vercel Sandbox supports at most ${VERCEL_SANDBOX_TAG_LIMIT} tags. ` +
            'eve reserves "agent", "channel", and "sessionId"; remove or consolidate custom tags.');
    }
    return tags;
}
export async function ensureVercelSandboxTags(sandbox, tags) {
    if (tags === undefined || areVercelSandboxTagsEqual(sandbox.tags, tags))
        return;
    await sandbox.update({ tags });
}
function areVercelSandboxTagsEqual(current, next) {
    const currentTags = current ?? {};
    const currentEntries = Object.entries(currentTags);
    const nextEntries = Object.entries(next);
    if (currentEntries.length !== nextEntries.length)
        return false;
    return nextEntries.every(([key, value]) => currentTags[key] === value);
}
export function errorMessage(error) {
    if (error instanceof Error) {
        const responseJson = Reflect.get(error, "json");
        const responseText = Reflect.get(error, "text");
        const responseBody = typeof responseText === "string" && responseText.length > 0
            ? responseText
            : responseJson !== undefined
                ? JSON.stringify(responseJson)
                : undefined;
        if (responseBody !== undefined)
            return `${error.message}: ${responseBody}`;
        return error.message;
    }
    return String(error);
}
