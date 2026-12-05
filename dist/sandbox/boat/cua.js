import { createHash, randomUUID } from "node:crypto";
import { detectImageMediaType } from "../../vendor/eve/internal/attachments/media-metadata.js";
import { BoatError } from "./client.js";
import { shellSingleQuote } from "./computer.js";
export const BOAT_CUA_DRIVER_BINARY = "/opt/ascii/cua-driver/cua-driver";
export const BOAT_CUA_DRIVER_SOCKET = "/run/ascii-cua/driver.sock";
export const BOAT_CUA_DRIVER_SERVICE = "cua-driver.service";
const VALID_TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const VALID_SESSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const DEFAULT_MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const IMAGE_PRODUCING_TOOLS = new Set([
    "get_window_state",
    "get_desktop_state",
    "get_browser_state",
    "verify_state",
    "zoom",
]);
const NO_SESSION_TOOLS = new Set(["list_sessions"]);
/**
 * Tools that act on the desktop in several steps. They run as a detached Boat
 * command whatever their timeout, so the client can stop them part way.
 */
const MULTI_STEP_TOOLS = new Set(["run_steps", "run_script", "type_text"]);
const IMAGE_WRITTEN_MARKER = "teve-cua-image-written";
const IN_SANDBOX_LIMIT_GRACE_SECONDS = 5;
const CUA_BATCH_BUDGET_SECONDS = 60;
const INLINE_IMAGE_KEYS = new Set(["screenshot_png_b64", "screenshot_b64", "screenshot_base64", "image_b64", "image_base64"]);
const LONG_BASE64_RUN = /[A-Za-z0-9+/_-]{4096,}={0,2}/g;
const INLINE_DATA_REMOVED = "[inline data removed]";
/** Validates a `cua-driver` MCP tool name (`snake_case`). */
export function assertCuaToolName(toolName) {
    const trimmed = toolName.trim();
    if (!VALID_TOOL_NAME.test(trimmed)) {
        throw new Error(`Invalid cua-driver tool name "${toolName}". Expected snake_case identifier.`);
    }
    return trimmed;
}
/** Derives a safe, non-`default` `cua-driver` session label from a sandbox or machine identity. */
export function defaultCuaSessionLabel(seed) {
    const hash = createHash("sha256").update(seed).digest("hex").slice(0, 12);
    return `teve-${hash}`;
}
function validateSessionLabel(label) {
    const trimmed = label.trim();
    if (!trimmed || trimmed === "default" || !VALID_SESSION_LABEL.test(trimmed)) {
        throw new Error(`Invalid cua-driver session label "${label}". Must be non-empty, not "default", and match ${VALID_SESSION_LABEL.source}.`);
    }
    return trimmed;
}
/** Detects PNG / JPEG / WebP media type from raw file magic bytes. */
export function detectCuaImageMediaType(bytes) {
    const detected = detectImageMediaType(bytes);
    if (detected === "image/png" || detected === "image/jpeg" || detected === "image/webp")
        return detected;
    return "image/png";
}
/** Builds the shell preamble that locates the `cua-driver` binary and Boat socket safely. */
export function buildCuaResolverPreamble(options = {}) {
    const binResolve = options.binaryPath
        ? `CUA_BIN=${shellSingleQuote(options.binaryPath)}; if [ ! -x "$CUA_BIN" ]; then echo "cua-driver not executable at $CUA_BIN" >&2; exit 127; fi`
        : `if [ -x ${shellSingleQuote(BOAT_CUA_DRIVER_BINARY)} ]; then CUA_BIN=${shellSingleQuote(BOAT_CUA_DRIVER_BINARY)}; elif command -v cua-driver >/dev/null 2>&1; then CUA_BIN=$(command -v cua-driver); else echo "cua-driver binary not found" >&2; exit 127; fi`;
    const socketResolve = options.socketPath
        ? `CUA_SOCK=${shellSingleQuote(options.socketPath)}`
        : `if [ -S ${shellSingleQuote(BOAT_CUA_DRIVER_SOCKET)} ]; then CUA_SOCK=${shellSingleQuote(BOAT_CUA_DRIVER_SOCKET)}; else CUA_SOCK=""; fi`;
    return `${binResolve}\n${socketResolve}`;
}
/**
 * Passes Cua arguments on stdin and screenshots through an out file. An in-sandbox timeout also applies
 * if the caller loses its process ID.
 */
export function buildCuaCallCommand(input) {
    const tool = assertCuaToolName(input.toolName);
    const preamble = buildCuaResolverPreamble({
        binaryPath: input.binaryPath,
        socketPath: input.socketPath,
    });
    if (!input.screenshotOutFile) {
        return [
            preamble,
            `if [ -n "$CUA_SOCK" ]; then exec "$CUA_BIN" call --socket "$CUA_SOCK" ${shellSingleQuote(tool)}; else exec "$CUA_BIN" call ${shellSingleQuote(tool)}; fi`,
        ].join("\n");
    }
    const outFile = shellSingleQuote(input.screenshotOutFile);
    const screenshotArg = ` --screenshot-out-file ${outFile}`;
    const limitSeconds = input.limitSeconds;
    if (limitSeconds !== undefined && (!Number.isInteger(limitSeconds) || limitSeconds < 1)) {
        throw new Error(`Invalid cua-driver limitSeconds "${limitSeconds}". Expected a positive integer.`);
    }
    // Unquoted on purpose: it expands to the `timeout` words, or to nothing.
    const limit = limitSeconds === undefined ? "" : "$CUA_LIMIT ";
    return [
        preamble,
        ...(limitSeconds === undefined
            ? []
            : [`if command -v timeout >/dev/null 2>&1; then CUA_LIMIT="timeout -k 5 ${limitSeconds}"; else CUA_LIMIT=""; fi`]),
        `if [ -n "$CUA_SOCK" ]; then ${limit}"$CUA_BIN" call --socket "$CUA_SOCK"${screenshotArg} ${shellSingleQuote(tool)}; else ${limit}"$CUA_BIN" call${screenshotArg} ${shellSingleQuote(tool)}; fi`,
        "rc=$?",
        input.discardScreenshot
            ? `rm -f ${outFile}`
            : `if [ -s ${outFile} ]; then printf '\\n%s\\n' ${shellSingleQuote(IMAGE_WRITTEN_MARKER)} >&2; fi`,
        "exit $rc",
    ].join("\n");
}
/**
 * Removes inline image data from a `cua-driver` result, so it cannot enter a
 * tool result and the workflow history behind it. Returns the first image
 * found under a known key, for the caller to return as a screenshot.
 */
export function stripCuaInlineImages(value) {
    let image;
    const strip = (current) => {
        if (typeof current === "string")
            return current.replace(LONG_BASE64_RUN, INLINE_DATA_REMOVED);
        if (Array.isArray(current))
            return current.map(strip);
        if (current === null || typeof current !== "object")
            return current;
        const source = current;
        const inlineKeys = Object.keys(source).filter((key) => INLINE_IMAGE_KEYS.has(key) && typeof source[key] === "string");
        const result = {};
        for (const [key, item] of Object.entries(source)) {
            if (inlineKeys.includes(key)) {
                image ??= {
                    base64: item,
                    ...(typeof source.screenshot_mime_type === "string" && { mediaType: source.screenshot_mime_type }),
                };
                continue;
            }
            if (key === "screenshot_mime_type" && inlineKeys.length > 0)
                continue;
            result[key] = strip(item);
        }
        return result;
    };
    const stripped = strip(value);
    return { value: stripped, ...(image !== undefined && { image }) };
}
function shouldCaptureScreenshot(toolName, args) {
    if (toolName === "run_steps") {
        const observe = args.observe;
        return Boolean(observe && typeof observe === "object" && !Array.isArray(observe) && observe.include_screenshot === true);
    }
    if (!IMAGE_PRODUCING_TOOLS.has(toolName))
        return false;
    if (args.include_screenshot === false)
        return false;
    if ((toolName === "get_browser_state" || toolName === "verify_state") && args.include_screenshot !== true) {
        return false;
    }
    return true;
}
function defaultCallTimeoutMs(toolName, payload, wantScreenshot) {
    if (toolName === "type_text" && typeof payload.text === "string") {
        return Math.min(180_000, Math.max(20_000, payload.text.length * 45 + 10_000));
    }
    if (toolName === "run_steps")
        return 65_000;
    return wantScreenshot ? 30_000 : 20_000;
}
function tryParseJson(text) {
    const trimmed = text.trim();
    if (!trimmed)
        return {};
    try {
        return JSON.parse(trimmed);
    }
    catch {
        return trimmed;
    }
}
export function createBoatCuaDriver(client, sandboxId, options = {}) {
    const session = options.session
        ? validateSessionLabel(options.session)
        : defaultCuaSessionLabel(options.sessionSeed ?? sandboxId);
    const defaultMaxBytes = options.maxScreenshotBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES;
    const restartDaemon = async (opts = {}) => {
        const result = await client.execCommand(sandboxId, {
            command: `systemctl --user restart ${BOAT_CUA_DRIVER_SERVICE}`,
            timeoutSeconds: Math.ceil((opts.timeoutMs ?? 20_000) / 1_000),
        }, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 20_000 });
        if (result.exitCode !== 0) {
            throw new BoatError(result.stderr.trim() || `Failed to restart ${BOAT_CUA_DRIVER_SERVICE}.`, 502);
        }
    };
    /**
     * Stopping the CLI can leave daemon steps running. Restarting the daemon cancels those steps and
     * invalidates its snapshots and element tokens.
     */
    const endDaemonWork = async () => {
        try {
            await restartDaemon({ timeoutMs: 15_000 });
            return true;
        }
        catch {
            return false;
        }
    };
    const call = async (toolName, args = {}, callOptions = {}) => {
        const tool = assertCuaToolName(toolName);
        const injectSession = callOptions.injectSession ?? true;
        const payload = { ...args };
        if (injectSession && !NO_SESSION_TOOLS.has(tool) && payload.session === undefined) {
            payload.session = session;
        }
        const keepScreenshot = callOptions.captureScreenshot !== false;
        const maxScreenshotBytes = callOptions.maxScreenshotBytes ?? defaultMaxBytes;
        const explicitOutFile = typeof payload.screenshot_out_file === "string" && payload.screenshot_out_file.trim()
            ? payload.screenshot_out_file.trim()
            : undefined;
        // Every call gets an out file. Without one the CLI prints a returned image
        // to stdout as base64, and stdout becomes the tool result.
        const tempOutFile = `/tmp/teve-cua-${randomUUID()}.img`;
        const multiStep = MULTI_STEP_TOOLS.has(tool);
        const timeoutMs = callOptions.timeoutMs ?? defaultCallTimeoutMs(tool, payload, shouldCaptureScreenshot(tool, payload));
        const timeoutSeconds = Math.ceil(timeoutMs / 1_000);
        const command = buildCuaCallCommand({
            binaryPath: options.binaryPath,
            discardScreenshot: !keepScreenshot,
            ...(multiStep && { limitSeconds: timeoutSeconds + IN_SANDBOX_LIMIT_GRACE_SECONDS }),
            screenshotOutFile: tempOutFile,
            socketPath: options.socketPath,
            toolName: tool,
        });
        let removeTempFile = true;
        try {
            let result;
            let started = false;
            try {
                result = await client.execCommand(sandboxId, {
                    command,
                    stdin: JSON.stringify(payload),
                    timeoutSeconds,
                    ...(multiStep && { detached: true }),
                }, {
                    signal: callOptions.signal,
                    timeoutMs,
                    onStarted: () => {
                        started = true;
                    },
                });
            }
            catch (error) {
                // The command was stopped or lost after it may have reached the daemon.
                // Only a 4xx answer to the start request means that Boat never ran it.
                const refused = !started && error instanceof BoatError && error.status >= 400 && error.status < 500;
                if (multiStep && !refused)
                    await endDaemonWork();
                throw error;
            }
            const imageWritten = result.stderr.includes(IMAGE_WRITTEN_MARKER);
            const stderrText = result.stderr.replace(IMAGE_WRITTEN_MARKER, "").trim();
            const timedOut = result.timedOut || (multiStep && result.exitCode === 124);
            removeTempFile = imageWritten || timedOut;
            if (timedOut) {
                const daemonEnded = multiStep ? await endDaemonWork() : undefined;
                const outcome = daemonEnded === undefined
                    ? "The command was stopped. The daemon can still finish this one action."
                    : daemonEnded
                        ? "The command was stopped and the cua-driver daemon was restarted, so no step still runs."
                        : tool === "run_steps"
                            ? `The command was stopped, and the cua-driver daemon could not be restarted. The daemon can run the steps it received for up to ${CUA_BATCH_BUDGET_SECONDS} more seconds.`
                            : "The command was stopped, and the cua-driver daemon could not be restarted. The daemon can still finish the call.";
                throw new BoatError(`cua-driver call ${tool} did not finish in ${timeoutSeconds} seconds. ${outcome} The desktop may be partly changed: read its state again before you retry.`, 504, { code: "cua_driver_timeout" });
            }
            if (result.exitCode !== 0) {
                const detail = stderrText ||
                    result.stdout.trim().replace(LONG_BASE64_RUN, INLINE_DATA_REMOVED) ||
                    `cua-driver call ${tool} exited with code ${result.exitCode}.`;
                throw new BoatError(detail, result.exitCode === 127 ? 501 : 502, {
                    code: result.exitCode === 127 ? "cua_driver_missing" : "cua_driver_error",
                });
            }
            const stripped = stripCuaInlineImages(tryParseJson(result.stdout));
            const data = stripped.value;
            const rawText = result.stdout.replace(LONG_BASE64_RUN, INLINE_DATA_REMOVED);
            let screenshot;
            const capturePath = imageWritten ? tempOutFile : explicitOutFile;
            if (keepScreenshot && capturePath) {
                try {
                    const bytes = await client.readArtifactBytes(sandboxId, capturePath, {
                        maxBytes: maxScreenshotBytes,
                        signal: callOptions.signal,
                    });
                    screenshot = {
                        bytes,
                        mediaType: detectCuaImageMediaType(bytes),
                    };
                }
                catch (error) {
                    if (!(error instanceof BoatError && (error.status === 404 || error.status === 400))) {
                        throw error;
                    }
                }
            }
            if (keepScreenshot && screenshot === undefined && stripped.image !== undefined) {
                const bytes = Buffer.from(stripped.image.base64, "base64");
                if (bytes.byteLength > 0 && bytes.byteLength <= maxScreenshotBytes) {
                    screenshot = { bytes, mediaType: detectCuaImageMediaType(bytes) };
                }
            }
            return {
                tool,
                data,
                rawText,
                ...(screenshot !== undefined && { screenshot }),
            };
        }
        finally {
            if (removeTempFile) {
                void client
                    .execCommand(sandboxId, { command: `rm -f ${shellSingleQuote(tempOutFile)}`, timeoutSeconds: 8 }, { timeoutMs: 8_000 })
                    .catch(() => undefined);
            }
        }
    };
    return {
        session,
        call,
        async status(opts = {}) {
            const preamble = buildCuaResolverPreamble({
                binaryPath: options.binaryPath,
                socketPath: options.socketPath,
            });
            const cmd = [
                preamble,
                'printf "BIN:%s\\nSOCK:%s\\n" "$CUA_BIN" "$CUA_SOCK"',
                'if [ -n "$CUA_SOCK" ]; then "$CUA_BIN" status --socket "$CUA_SOCK"; else "$CUA_BIN" status; fi',
            ].join("\n");
            const result = await client.execCommand(sandboxId, { command: cmd, timeoutSeconds: Math.ceil((opts.timeoutMs ?? 15_000) / 1_000) }, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 15_000 });
            if (result.exitCode === 127) {
                return {
                    available: false,
                    running: false,
                    binary: null,
                    socket: null,
                    output: result.stderr.trim() || result.stdout.trim(),
                };
            }
            const binary = /^BIN:(.*)$/m.exec(result.stdout)?.[1]?.trim() || null;
            const socket = /^SOCK:(.*)$/m.exec(result.stdout)?.[1]?.trim() || null;
            const body = result.stdout.replace(/^BIN:.*\n?/m, "").replace(/^SOCK:.*\n?/m, "").trim();
            const combined = [body, result.stderr.trim()].filter(Boolean).join("\n");
            const notRunning = /\bnot running\b|\bunhealthy\b|\bstopped\b/i.test(combined);
            return {
                available: true,
                running: result.exitCode === 0 && !notRunning,
                binary,
                socket,
                output: combined,
            };
        },
        async doctor(opts = {}) {
            const preamble = buildCuaResolverPreamble({
                binaryPath: options.binaryPath,
                socketPath: options.socketPath,
            });
            const cmd = `${preamble}\nexec "$CUA_BIN" doctor --json`;
            const result = await client.execCommand(sandboxId, { command: cmd, timeoutSeconds: Math.ceil((opts.timeoutMs ?? 20_000) / 1_000) }, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 20_000 });
            if (result.exitCode !== 0 && !result.stdout.trim()) {
                throw new BoatError(result.stderr.trim() || "cua-driver doctor failed.", 502);
            }
            return tryParseJson(result.stdout);
        },
        restart: (opts = {}) => restartDaemon(opts),
        async listTools(opts = {}) {
            const preamble = buildCuaResolverPreamble({
                binaryPath: options.binaryPath,
                socketPath: options.socketPath,
            });
            const cmd = `${preamble}\nexec "$CUA_BIN" list-tools`;
            const result = await client.execCommand(sandboxId, { command: cmd, timeoutSeconds: Math.ceil((opts.timeoutMs ?? 15_000) / 1_000) }, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 15_000 });
            if (result.exitCode !== 0) {
                throw new BoatError(result.stderr.trim() || "Could not list cua-driver tools.", 502);
            }
            const tools = [];
            for (const rawLine of result.stdout.split(/\r?\n/)) {
                const idx = rawLine.indexOf(":");
                if (idx <= 0)
                    continue;
                const name = rawLine.slice(0, idx).trim();
                const summary = rawLine.slice(idx + 1).trim();
                if (VALID_TOOL_NAME.test(name)) {
                    tools.push({ name, summary });
                }
            }
            return tools;
        },
        async describe(toolName, opts = {}) {
            const tool = assertCuaToolName(toolName);
            const preamble = buildCuaResolverPreamble({
                binaryPath: options.binaryPath,
                socketPath: options.socketPath,
            });
            const cmd = `${preamble}\nexec "$CUA_BIN" describe ${shellSingleQuote(tool)}`;
            const result = await client.execCommand(sandboxId, { command: cmd, timeoutSeconds: Math.ceil((opts.timeoutMs ?? 15_000) / 1_000) }, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 15_000 });
            if (result.exitCode !== 0) {
                throw new BoatError(result.stderr.trim() || `Could not describe cua-driver tool "${tool}".`, 502);
            }
            return result.stdout.trim();
        },
        startSession: (args, opts) => call("start_session", args, opts),
        endSession: (args, opts) => call("end_session", args, opts),
        getSession: (args, opts) => call("get_session", args, opts),
        listSessions: (opts) => call("list_sessions", {}, { ...opts, injectSession: false }),
        getGuide: (args, opts) => call("get_guide", args, opts),
        listApps: (args, opts) => call("list_apps", args, opts),
        listWindows: (args, opts) => call("list_windows", args, opts),
        getWindowState: (args, opts) => call("get_window_state", args, opts),
        getDesktopState: (args, opts) => call("get_desktop_state", args, opts),
        getScreenSize: (args, opts) => call("get_screen_size", args, opts),
        verifyState: (args, opts) => call("verify_state", args, opts),
        zoom: (args, opts) => call("zoom", args, opts),
        launchApp: (args, opts) => call("launch_app", args, opts),
        killApp: (args, opts) => call("kill_app", args, opts),
        bringToFront: (args, opts) => call("bring_to_front", args, opts),
        setWindowFrame: (args, opts) => call("set_window_frame", args, opts),
        invokeMenu: (args, opts) => call("invoke_menu", args, opts),
        click: (args, opts) => call("click", args, opts),
        doubleClick: (args, opts) => call("double_click", args, opts),
        rightClick: (args, opts) => call("right_click", args, opts),
        moveCursor: (args, opts) => call("move_cursor", args, opts),
        drag: (args, opts) => call("drag", args, opts),
        scroll: (args, opts) => call("scroll", args, opts),
        typeText: (args, opts) => call("type_text", args, opts),
        pressKey: (args, opts) => call("press_key", args, opts),
        hotkey: (args, opts) => call("hotkey", args, opts),
        setValue: (args, opts) => call("set_value", args, opts),
        getBrowserState: (args, opts) => call("get_browser_state", args, opts),
        browserPrepare: (args, opts) => call("browser_prepare", args, opts),
        browserNavigate: (args, opts) => call("browser_navigate", args, opts),
        browserClick: (args, opts) => call("browser_click", args, opts),
        browserType: (args, opts) => call("browser_type", args, opts),
        browserPointer: (args, opts) => call("browser_pointer", args, opts),
        browserSelect: (args, opts) => call("browser_select", args, opts),
        browserDialog: (args, opts) => call("browser_dialog", args, opts),
        browserSetInputFiles: (args, opts) => call("browser_set_input_files", args, opts),
        browserDownload: (args, opts) => call("browser_download", args, opts),
        clipboardRead: (args, opts) => call("clipboard_read", args, opts),
        clipboardWrite: (args, opts) => call("clipboard_write", args, opts),
        runSteps: (args, opts) => call("run_steps", args, opts),
        runScript: (args, opts) => call("run_script", args, opts),
    };
}
