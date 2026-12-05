import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
};
const built = ["../ui/", "../../dist/ui/"].map((relative) => fileURLToPath(new URL(relative, import.meta.url)));
export function createUiRoutes() {
    const root = built.find((directory) => existsSync(path.join(directory, "index.html")));
    return async (request) => {
        const { pathname } = new URL(request.url);
        if (root === undefined || request.method !== "GET")
            return undefined;
        if (pathname !== "/" && !pathname.startsWith("/assets/"))
            return undefined;
        let decoded;
        try {
            decoded = pathname === "/" ? "index.html" : decodeURIComponent(pathname);
        }
        catch {
            return undefined;
        }
        const file = path.join(root, decoded);
        // A path with `..` in it must not leave the page's directory.
        if (!file.startsWith(root))
            return undefined;
        const content = await readFile(file).catch(() => undefined);
        if (content === undefined)
            return undefined;
        return new Response(new Uint8Array(content), {
            headers: {
                "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
                "cache-control": pathname === "/" ? "no-store" : "public, max-age=31536000, immutable",
            },
        });
    };
}
