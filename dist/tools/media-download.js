import { lookup } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";
import { isPrivateOrReservedIpAddress } from "../vendor/eve/shared/network-address.js";
const publicAddress = (address) => {
    const family = isIP(address);
    return (family === 4 || (family === 6 && /^[23]/i.test(address))) && !isPrivateOrReservedIpAddress(address);
};
/** Direct HTTPS with a pinned public DNS answer, rechecked on every redirect. */
export async function downloadToolMedia(input, maxBytes, cancel) {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(15_000)]);
    let url = new URL(input);
    for (let redirects = 0; redirects <= 3; redirects++) {
        if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
            throw new Error("The file URL must use public HTTPS.");
        }
        const host = url.hostname.replace(/^\[|\]$/g, "");
        if (isPrivateOrReservedIpAddress(host) || (isIP(host) && !publicAddress(host))) {
            throw new Error("The file URL must use a public address.");
        }
        const response = await new Promise((resolve, reject) => {
            request(url, {
                agent: false,
                signal,
                ...{ autoSelectFamily: false },
                lookup(hostname, _options, callback) {
                    lookup(hostname, { all: true }, (error, addresses) => {
                        const address = addresses?.[0];
                        if (error || address === undefined || addresses.some(({ address }) => !publicAddress(address))) {
                            callback(error ?? new Error("The file hostname did not resolve to public addresses."), "", 4);
                            return;
                        }
                        callback(null, address.address, address.family);
                    });
                },
            }, resolve).on("error", reject).end();
        });
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
            response.destroy();
            url = new URL(response.headers.location, url);
            continue;
        }
        if (status !== 200 || Number(response.headers["content-length"]) > maxBytes) {
            response.destroy();
            throw new Error("The file download failed or exceeded its size limit.");
        }
        let size = 0;
        const chunks = [];
        for await (const chunk of response) {
            size += chunk.length;
            if (size > maxBytes) {
                response.destroy();
                throw new Error("The file download exceeded its size limit.");
            }
            chunks.push(chunk);
        }
        return Buffer.concat(chunks, size);
    }
    throw new Error("The file URL redirected too many times.");
}
