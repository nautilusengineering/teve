import { assertPublicHostname, cancelResponseBody, createPublicDispatcher, fetchWithDispatcher, readBoundedResponse, } from "../public-destination.js";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
const WEB_FETCH_DESTINATION_POLICY = { allowLoopback: false };
export async function requestPublicUrl(urlText, options) {
    let url = parseHttpsUrl(urlText);
    for (let redirectCount = 0;; redirectCount++) {
        const { dispatcher, response } = await requestOnce(url, options);
        try {
            const location = response.headers.get("location");
            if (location !== null &&
                REDIRECT_STATUSES.has(response.status) &&
                redirectCount < MAX_REDIRECTS) {
                await cancelResponseBody(response);
                url = parseHttpsUrl(new URL(location, url).toString());
                continue;
            }
            return await readBoundedResponse(response, options.maxResponseSize);
        }
        finally {
            await dispatcher.close();
        }
    }
}
function parseHttpsUrl(urlText) {
    let url;
    try {
        url = new URL(urlText);
    }
    catch {
        throw new Error("URL must be a valid absolute https:// URL.");
    }
    if (url.protocol !== "https:") {
        throw new Error("URL must start with https://");
    }
    return url;
}
async function requestOnce(url, options) {
    assertPublicHostname(url.hostname, WEB_FETCH_DESTINATION_POLICY);
    const dispatcher = await createPublicDispatcher(WEB_FETCH_DESTINATION_POLICY);
    try {
        const response = await fetchWithDispatcher(url, {
            dispatcher,
            headers: options.headers,
            redirect: "manual",
            signal: options.signal,
        });
        return { dispatcher, response };
    }
    catch (error) {
        await dispatcher.close();
        throw error;
    }
}
