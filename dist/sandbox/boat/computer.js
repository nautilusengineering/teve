import { randomUUID } from "node:crypto";
import { shellQuote } from "../../vendor/eve/shared/shell-quote.js";
import { BoatError } from "./client.js";
const MAX_COORD = 32_767;
const MAX_TEXT_LENGTH = 20_000;
const VALID_KEY = /^[A-Za-z0-9_+]+$/;
const VALID_DISPLAY = /^:[0-9]+(?:\.[0-9]+)?$/;
const BUTTON_MAP = { left: 1, middle: 2, right: 3 };
const SCROLL_MAP = { up: 4, down: 5, left: 6, right: 7 };
export const shellSingleQuote = shellQuote;
function assertCoord(name, value) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_COORD) {
        throw new Error(`${name} must be an integer between 0 and ${MAX_COORD}.`);
    }
    return value;
}
function assertButton(button) {
    const mapped = BUTTON_MAP[button ?? "left"];
    if (!mapped) {
        throw new Error("button must be left, middle, or right.");
    }
    return mapped;
}
function assertWindowId(windowId) {
    if (typeof windowId !== "number" || !Number.isInteger(windowId) || windowId <= 0 || windowId > 2_147_483_647) {
        throw new Error("windowId must be a positive 32-bit integer.");
    }
    return windowId;
}
function assertText(text) {
    if (typeof text !== "string" || text.length === 0) {
        throw new Error("text must be a non-empty string.");
    }
    if (text.length > MAX_TEXT_LENGTH) {
        throw new Error(`text exceeds ${MAX_TEXT_LENGTH.toLocaleString("en-US")} characters.`);
    }
    return text;
}
function displayPrefix(display) {
    if (display === undefined)
        return "export DISPLAY=${DISPLAY:-:0}";
    const trimmed = display.trim();
    if (!VALID_DISPLAY.test(trimmed)) {
        throw new Error(`Invalid X11 display "${display}". Expected a display like ":0".`);
    }
    return `export DISPLAY=${shellSingleQuote(trimmed)}`;
}
/** Normalizes an X11 or portable key name to `cua-driver`'s key vocabulary. */
export function normalizeCuaKeyName(raw) {
    const lower = raw.trim().toLowerCase();
    switch (lower) {
        case "return":
        case "enter":
        case "kp_enter":
            return "return";
        case "backspace":
            return "delete";
        case "escape":
        case "esc":
            return "escape";
        case "page_down":
        case "next":
            return "pagedown";
        case "page_up":
        case "prior":
            return "pageup";
        case "control":
        case "control_l":
        case "control_r":
            return "ctrl";
        case "alt_l":
        case "alt_r":
            return "alt";
        case "shift_l":
        case "shift_r":
            return "shift";
        case "super":
        case "super_l":
        case "super_r":
        case "meta":
            return "cmd";
        default:
            return lower;
    }
}
export function buildScreenSizeCommand(display) {
    return `${displayPrefix(display)} && xdotool getdisplaygeometry`;
}
export function buildClickCommand(input, display) {
    const x = assertCoord("x", input.x);
    const y = assertCoord("y", input.y);
    const button = assertButton(input.button);
    const clicks = input.clicks ?? 1;
    if (!Number.isInteger(clicks) || clicks < 1 || clicks > 3) {
        throw new Error("clicks must be an integer between 1 and 3.");
    }
    return `${displayPrefix(display)} && xdotool mousemove --sync ${x} ${y} click --repeat ${clicks} --delay 100 ${button}`;
}
export function buildMoveCommand(input, display) {
    const x = assertCoord("x", input.x);
    const y = assertCoord("y", input.y);
    return `${displayPrefix(display)} && xdotool mousemove --sync ${x} ${y}`;
}
export function buildDragCommand(input, display) {
    const x = assertCoord("x", input.x);
    const y = assertCoord("y", input.y);
    const toX = assertCoord("toX", input.toX);
    const toY = assertCoord("toY", input.toY);
    const button = assertButton(input.button);
    return `${displayPrefix(display)} && xdotool mousemove --sync ${x} ${y} mousedown ${button} mousemove --sync ${toX} ${toY} mouseup ${button}`;
}
/**
 * Types arbitrary Unicode text via base64 -> clipboard (`xclip`) -> Ctrl+V,
 * falling back to `xdotool type --file -` when `xclip` is unavailable.
 */
export function buildTypeCommand(input, display) {
    const text = assertText(input.text);
    const b64 = Buffer.from(text, "utf8").toString("base64");
    return `${displayPrefix(display)} && if command -v xclip >/dev/null 2>&1; then printf %s '${b64}' | base64 -d | xclip -selection clipboard && xdotool key --clearmodifiers ctrl+v; else printf %s '${b64}' | base64 -d | xdotool type --clearmodifiers --delay 12 --file -; fi`;
}
export function buildKeyCommand(input, display) {
    const key = input.key.trim();
    if (!VALID_KEY.test(key) || key.length > 64) {
        throw new Error(`Invalid key "${input.key}". Use key names like Return, Tab, Escape, ctrl+l, or Page_Down.`);
    }
    return `${displayPrefix(display)} && xdotool key --clearmodifiers ${shellSingleQuote(key)}`;
}
export function buildScrollCommand(input, display) {
    const x = assertCoord("x", input.x);
    const y = assertCoord("y", input.y);
    const button = SCROLL_MAP[input.direction];
    if (!button) {
        throw new Error("direction must be up, down, left, or right.");
    }
    const amount = input.amount ?? 3;
    if (!Number.isInteger(amount) || amount < 1 || amount > 20) {
        throw new Error("amount must be an integer between 1 and 20.");
    }
    return `${displayPrefix(display)} && xdotool mousemove --sync ${x} ${y} click --repeat ${amount} --delay 80 ${button}`;
}
export function buildOpenUrlCommand(input, display) {
    let parsed;
    try {
        parsed = new URL(input.url);
    }
    catch {
        throw new Error("url must be a valid HTTP or HTTPS URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Only http:// and https:// URLs are allowed.");
    }
    const safeUrl = shellSingleQuote(parsed.href);
    return `${displayPrefix(display)} && (nohup xdg-open ${safeUrl} >/dev/null 2>&1 </dev/null & sleep 0.2)`;
}
export function buildListWindowsCommand(display) {
    return [
        displayPrefix(display),
        'for wid in $(xdotool search --onlyvisible --name "" 2>/dev/null || true); do',
        '  name=$(xdotool getwindowname "$wid" 2>/dev/null | tr "\\r\\n" " " | head -c 200 || true)',
        '  if [ -n "$name" ]; then printf "%s\\t%s\\n" "$wid" "$name"; fi',
        "done",
    ].join("\n");
}
export function buildFocusWindowCommand(input, display) {
    const windowId = assertWindowId(input.windowId);
    return `${displayPrefix(display)} && xdotool windowactivate --sync ${windowId}`;
}
export function buildReadClipboardCommand(display) {
    return `${displayPrefix(display)} && if command -v xclip >/dev/null 2>&1; then xclip -o -selection clipboard 2>/dev/null || true; elif command -v xsel >/dev/null 2>&1; then xsel -ob 2>/dev/null || true; else echo "Neither xclip nor xsel is installed." >&2; exit 1; fi`;
}
export function buildWriteClipboardCommand(input, display) {
    const text = assertText(input.text);
    const b64 = Buffer.from(text, "utf8").toString("base64");
    return `${displayPrefix(display)} && if command -v xclip >/dev/null 2>&1; then printf %s '${b64}' | base64 -d | xclip -selection clipboard; elif command -v xsel >/dev/null 2>&1; then printf %s '${b64}' | base64 -d | xsel -ib; else echo "Neither xclip nor xsel is installed." >&2; exit 1; fi`;
}
/** Parses `xdotool getdisplaygeometry` output (`1280 720`). */
export function parseScreenGeometry(output) {
    const match = /(\d+)\s+(\d+)/.exec(output);
    if (!match)
        return { width: 1280, height: 720 };
    return {
        width: Number(match[1]) || 1280,
        height: Number(match[2]) || 720,
    };
}
/** Parses `<windowId>\t<title>` lines from {@link buildListWindowsCommand}. */
export function parseWindowList(output) {
    const windows = [];
    for (const rawLine of output.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line)
            continue;
        const tab = line.indexOf("\t");
        if (tab <= 0)
            continue;
        const id = Number(line.slice(0, tab));
        const title = line.slice(tab + 1).trim();
        if (Number.isInteger(id) && id > 0 && title) {
            windows.push({ id, title });
        }
    }
    return windows;
}
function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value)
        ? value
        : {};
}
function firstNumber(...values) {
    for (const v of values) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0)
            return v;
    }
    return undefined;
}
function firstString(...values) {
    for (const v of values) {
        if (typeof v === "string" && v.trim())
            return v.trim();
    }
    return undefined;
}
const DESKTOP_TARGET = { kind: "desktop", display_id: "primary" };
/**
 * Creates a {@link BoatComputerController} bound to a specific Boat sandbox ID.
 * When `cua` is supplied and `backend` is `"auto"` (default) or `"cua-driver"`,
 * desktop actions execute through Boat's `cua-driver` daemon first.
 */
export function createBoatComputer(client, sandboxId, defaults = {}) {
    const requestedBackend = defaults.backend ?? (defaults.cua ? "auto" : "x11");
    let resolvedBackend;
    const chooseBackend = async (signal) => {
        if (requestedBackend === "x11")
            return "x11";
        if (requestedBackend === "cua-driver") {
            if (!defaults.cua) {
                throw new Error('Boat computer backend is set to "cua-driver", but no BoatCuaDriver instance was provided.');
            }
            return "cua-driver";
        }
        if (!defaults.cua)
            return "x11";
        if (resolvedBackend !== undefined)
            return resolvedBackend;
        signal?.throwIfAborted();
        try {
            const status = await defaults.cua.status({ signal, timeoutMs: 8_000 });
            resolvedBackend = status.running ? "cua-driver" : "x11";
            return resolvedBackend;
        }
        catch (error) {
            if (signal?.aborted)
                throw signal.reason ?? error;
            return "x11";
        }
    };
    const runX11 = async (command, errorMessage, options = {}) => {
        const result = await client.execCommand(sandboxId, {
            command,
            timeoutSeconds: Math.ceil((options.timeoutMs ?? 15_000) / 1_000),
        }, {
            signal: options.signal,
            timeoutMs: options.timeoutMs ?? 15_000,
        });
        if (result.exitCode !== 0) {
            throw new BoatError(result.stderr.trim() || errorMessage, 502);
        }
        return result;
    };
    return {
        async screenshot(options = {}) {
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const res = await defaults.cua.getDesktopState({
                    ...(options.maxWidth !== undefined && { max_image_dimension: options.maxWidth }),
                }, {
                    captureScreenshot: true,
                    maxScreenshotBytes: options.maxBytes,
                    signal: options.signal,
                    timeoutMs: options.timeoutMs ?? 25_000,
                });
                if (!res.screenshot) {
                    throw new BoatError("cua-driver get_desktop_state did not return a screenshot image.", 502);
                }
                const meta = asRecord(res.data);
                const width = firstNumber(meta.screenshot_width, meta.width, meta.logical_width, meta.screenshot_original_width) ?? 1280;
                const height = firstNumber(meta.screenshot_height, meta.height, meta.logical_height, meta.screenshot_original_height) ?? 720;
                const activeWindow = firstString(meta.active_window, meta.focused_window_title, meta.frontmost_app) ?? "";
                const captureId = firstString(meta.capture_id);
                return {
                    bytes: res.screenshot.bytes,
                    mediaType: res.screenshot.mediaType,
                    width,
                    height,
                    activeWindow,
                    ...(captureId !== undefined && { captureId }),
                };
            }
            const display = options.display ?? defaults.display;
            const quality = Math.min(Math.max(Math.round(options.quality ?? 80), 30), 95);
            const filePath = `/tmp/teve-screen-${randomUUID()}.jpg`;
            const maxWidth = options.maxWidth && Number.isInteger(options.maxWidth) && options.maxWidth > 0
                ? options.maxWidth
                : undefined;
            const resizeStep = maxWidth
                ? `if command -v convert >/dev/null 2>&1; then convert "$f" -resize '${maxWidth}x>' -quality ${quality} "$f"; fi`
                : "";
            const captureCmd = [
                displayPrefix(display),
                `f=${shellSingleQuote(filePath)}`,
                `(scrot -o -p -q ${quality} "$f" 2>/dev/null || import -window root -quality ${quality} "$f" 2>/dev/null || ffmpeg -y -f x11grab -draw_mouse 1 -i "$DISPLAY" -frames:v 1 -q:v 4 "$f" >/dev/null 2>&1)`,
                resizeStep,
                `geom=$(xdotool getdisplaygeometry 2>/dev/null || echo "1280 720")`,
                `win=$(xdotool getactivewindow getwindowname 2>/dev/null | tr '\\r\\n' ' ' | head -c 200 || true)`,
                `printf 'GEOM:%s\\nWIN:%s\\n' "$geom" "$win"`,
            ]
                .filter(Boolean)
                .join(" && ");
            try {
                const result = await client.execCommand(sandboxId, {
                    command: captureCmd,
                    timeoutSeconds: Math.ceil((options.timeoutMs ?? 25_000) / 1_000),
                }, { signal: options.signal, timeoutMs: options.timeoutMs ?? 25_000 });
                if (result.exitCode !== 0) {
                    throw new BoatError(result.stderr.trim() || "Could not capture desktop screenshot.", 502);
                }
                const bytes = await client.readArtifactBytes(sandboxId, filePath, {
                    maxBytes: options.maxBytes,
                    signal: options.signal,
                });
                const geomLine = /^GEOM:(.+)$/m.exec(result.stdout)?.[1] ?? "";
                const winLine = /^WIN:(.*)$/m.exec(result.stdout)?.[1]?.trim() ?? "";
                const { width, height } = parseScreenGeometry(geomLine);
                return {
                    bytes,
                    mediaType: "image/jpeg",
                    width,
                    height,
                    activeWindow: winLine,
                };
            }
            finally {
                void client
                    .execCommand(sandboxId, { command: `rm -f ${shellSingleQuote(filePath)}`, timeoutSeconds: 8 }, { timeoutMs: 8_000 })
                    .catch(() => undefined);
            }
        },
        async getScreenSize(options = {}) {
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const res = await defaults.cua.getScreenSize({}, { signal: options.signal, timeoutMs: options.timeoutMs });
                const meta = asRecord(res.data);
                const width = firstNumber(meta.width, meta.logical_width);
                const height = firstNumber(meta.height, meta.logical_height);
                const scaleFactor = firstNumber(meta.scale_factor, meta.scaleFactor);
                if (width && height) {
                    return { width, height, ...(scaleFactor !== undefined && { scaleFactor }) };
                }
                return parseScreenGeometry(res.rawText);
            }
            const result = await runX11(buildScreenSizeCommand(options.display ?? defaults.display), "Could not read desktop screen size.", options);
            return parseScreenGeometry(result.stdout);
        },
        async click(input, options = {}) {
            const x = assertCoord("x", input.x);
            const y = assertCoord("y", input.y);
            assertButton(input.button);
            const clicks = input.clicks ?? 1;
            if (!Number.isInteger(clicks) || clicks < 1 || clicks > 3) {
                throw new Error("clicks must be an integer between 1 and 3.");
            }
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                await defaults.cua.click({
                    target: DESKTOP_TARGET,
                    x,
                    y,
                    button: input.button ?? "left",
                    ...(clicks > 1 && { count: clicks }),
                }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildClickCommand(input, options.display ?? defaults.display), "Desktop click failed.", options);
        },
        async move(input, options = {}) {
            const x = assertCoord("x", input.x);
            const y = assertCoord("y", input.y);
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                await defaults.cua.moveCursor({ target: DESKTOP_TARGET, x, y, delivery_mode: "foreground" }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildMoveCommand(input, options.display ?? defaults.display), "Desktop mouse move failed.", options);
        },
        async drag(input, options = {}) {
            const x = assertCoord("x", input.x);
            const y = assertCoord("y", input.y);
            const toX = assertCoord("toX", input.toX);
            const toY = assertCoord("toY", input.toY);
            assertButton(input.button);
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                await defaults.cua.drag({
                    target: DESKTOP_TARGET,
                    from_x: x,
                    from_y: y,
                    to_x: toX,
                    to_y: toY,
                    button: input.button ?? "left",
                }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildDragCommand(input, options.display ?? defaults.display), "Desktop drag failed.", options);
        },
        async type(input, options = {}) {
            const text = assertText(input.text);
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const typeTimeoutMs = options.timeoutMs ?? Math.min(180_000, Math.max(20_000, text.length * 45 + 10_000));
                await defaults.cua.typeText({ target: DESKTOP_TARGET, text }, { signal: options.signal, timeoutMs: typeTimeoutMs });
                return;
            }
            await runX11(buildTypeCommand(input, options.display ?? defaults.display), "Desktop typing failed.", options);
        },
        async key(input, options = {}) {
            const trimmed = input.key.trim();
            if (!VALID_KEY.test(trimmed) || trimmed.length > 64) {
                throw new Error(`Invalid key "${input.key}". Use key names like Return, Tab, Escape, ctrl+l, or Page_Down.`);
            }
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const parts = trimmed.split("+").filter(Boolean).map(normalizeCuaKeyName);
                if (parts.length > 1) {
                    await defaults.cua.hotkey({ target: DESKTOP_TARGET, keys: parts }, { signal: options.signal, timeoutMs: options.timeoutMs });
                }
                else {
                    await defaults.cua.pressKey({ target: DESKTOP_TARGET, key: parts[0] }, { signal: options.signal, timeoutMs: options.timeoutMs });
                }
                return;
            }
            await runX11(buildKeyCommand(input, options.display ?? defaults.display), "Desktop key press failed.", options);
        },
        async scroll(input, options = {}) {
            const x = assertCoord("x", input.x);
            const y = assertCoord("y", input.y);
            if (!SCROLL_MAP[input.direction]) {
                throw new Error("direction must be up, down, left, or right.");
            }
            const amount = input.amount ?? 3;
            if (!Number.isInteger(amount) || amount < 1 || amount > 20) {
                throw new Error("amount must be an integer between 1 and 20.");
            }
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                await defaults.cua.scroll({ target: DESKTOP_TARGET, x, y, direction: input.direction, amount }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildScrollCommand(input, options.display ?? defaults.display), "Desktop scroll failed.", options);
        },
        async openUrl(input, options = {}) {
            await runX11(buildOpenUrlCommand(input, options.display ?? defaults.display), "Could not open URL on desktop.", { ...options, timeoutMs: options.timeoutMs ?? 20_000 });
        },
        async listWindows(options = {}) {
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const res = await defaults.cua.listWindows({}, { signal: options.signal, timeoutMs: options.timeoutMs });
                const raw = asRecord(res.data);
                const items = Array.isArray(res.data)
                    ? res.data
                    : Array.isArray(raw.windows)
                        ? raw.windows
                        : [];
                const windows = [];
                for (const entry of items) {
                    const rec = asRecord(entry);
                    const id = firstNumber(rec.window_id, rec.id);
                    const title = firstString(rec.title, rec.name, rec.app_name) ?? "";
                    const pid = firstNumber(rec.pid);
                    const appName = firstString(rec.app_name, rec.app);
                    if (id !== undefined) {
                        windows.push({
                            id,
                            title,
                            ...(pid !== undefined && { pid }),
                            ...(appName !== undefined && { appName }),
                        });
                    }
                }
                return windows;
            }
            const result = await runX11(buildListWindowsCommand(options.display ?? defaults.display), "Could not list desktop windows.", options);
            return parseWindowList(result.stdout);
        },
        async focusWindow(input, options = {}) {
            const windowId = assertWindowId(input.windowId);
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua && input.pid !== undefined) {
                await defaults.cua.bringToFront({ pid: input.pid, window_id: windowId }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildFocusWindowCommand({ windowId }, options.display ?? defaults.display), "Could not focus desktop window.", options);
        },
        async readClipboard(options = {}) {
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                const res = await defaults.cua.clipboardRead({ include_text: true }, { signal: options.signal, timeoutMs: options.timeoutMs });
                const rec = asRecord(res.data);
                if (typeof rec.text === "string")
                    return rec.text;
                return typeof res.data === "string" ? res.data : res.rawText;
            }
            const result = await runX11(buildReadClipboardCommand(options.display ?? defaults.display), "Could not read desktop clipboard.", options);
            return result.stdout;
        },
        async writeClipboard(input, options = {}) {
            const text = assertText(input.text);
            const backend = await chooseBackend(options.signal);
            if (backend === "cua-driver" && defaults.cua) {
                await defaults.cua.clipboardWrite({ text }, { signal: options.signal, timeoutMs: options.timeoutMs });
                return;
            }
            await runX11(buildWriteClipboardCommand(input, options.display ?? defaults.display), "Could not write desktop clipboard.", options);
        },
    };
}
