import { z } from "zod";
import { defineTool } from "../../define.js";
import { toolOutput, toolOutputPart } from "../../tools/index.js";
import { toolMediaEnabled } from "../../tools/read-file-media.js";
import { isBoatSandboxSession } from "./connection.js";
const coord = z.number().int().min(0).max(32_767);
function filenameForMediaType(prefix, mediaType) {
    if (mediaType === "image/png")
        return `${prefix}.png`;
    if (mediaType === "image/webp")
        return `${prefix}.webp`;
    return `${prefix}.jpg`;
}
/**
 * Reusable system-prompt guidance for agents using `computer_*` pixel tools on
 * a persistent Boat visual desktop.
 */
export const BOAT_COMPUTER_INSTRUCTIONS = `## Visual computer

You are bound to a persistent Linux desktop machine (hosted on Boat) with a graphical display, web browser, and filesystem that persists across sessions and sleeps.

- Use your \`computer_*\` tools when a task requires interacting with a web dashboard, GUI application, or maintaining a signed-in browser session.
- Always start GUI work with \`computer_screenshot\` (or \`computer_open_url\` followed by \`computer_screenshot\`) so you can see the live layout and pixel coordinates before clicking or typing.
- Coordinates are desktop pixels matching the dimensions reported by \`computer_screenshot\` and \`computer_get_screen_size\`.
- Never guess passwords or attempt to solve or bypass a CAPTCHA, 2FA challenge, or sign-in gate yourself. Instead, use \`ask_question\` to ask a teammate to open the live desktop viewer, take control, complete sign-in or verification directly, and reply once ready.`;
/**
 * Reusable system-prompt guidance for agents driving Boat's preinstalled
 * `cua-driver` daemon (accessibility-first GUI + typed CDP browser automation).
 */
export const BOAT_CUA_INSTRUCTIONS = `## Visual computer (Cua Driver)

You are bound to a persistent Linux desktop machine (hosted on Boat) running \`cua-driver\` (\`/opt/ascii/cua-driver/cua-driver\` over \`/run/ascii-cua/driver.sock\`). Browser sessions, logins, and files persist across sleeps and threads.

- Prefer semantic targeting over raw coordinates:
  1. Discover targets with \`cua_list_windows\` / \`cua_list_apps\`.
  2. For Chromium/Chrome web pages, bind the browser window with \`cua_get_browser_state({ pid, window_id })\`, snapshot with \`snapshot_format: "semantic_v2"\`, and act with \`cua_browser_navigate\`, \`cua_browser_click\`, and \`cua_browser_type\` using fresh \`ref\` values.
  3. For native GUI windows (e.g. desktop applications, dialogs, browser chrome), snapshot with \`cua_get_window_state({ pid, window_id })\` and act using fresh \`element_token\` handles (or window-local screenshot pixels when an element is missing from the accessibility tree). Re-read with \`since: "latest"\` to verify changes cheaply.
  4. Use \`cua_get_desktop_state\` and \`target: { kind: "desktop", display_id: "primary" }\` only when exact-window targeting is unavailable.
- Keep background delivery by default; inside a dedicated Boat sandbox, pass \`delivery_mode: "foreground"\` when a Linux Chromium tab or widget requires foreground focus to accept trusted input.
- Use \`cua_describe\` + \`cua_call\` to inspect or invoke any additional \`cua-driver\` tool (such as \`browser_prepare\`, \`browser_select\`, \`browser_dialog\`, \`launch_app\`, \`set_value\`, \`invoke_menu\`, or \`zoom\`).
- Never guess passwords or attempt to solve or bypass a CAPTCHA, 2FA challenge, or sign-in gate yourself. Instead, use \`ask_question\` to ask a teammate to open the live desktop viewer, take control, complete sign-in or verification directly, and reply once ready.`;
const cuaTargetSchema = z
    .union([
    z.object({ kind: z.literal("window"), pid: z.number().int().positive(), window_id: z.number().int().nonnegative() }),
    z.object({ kind: z.literal("desktop"), display_id: z.string().default("primary") }),
])
    .optional();
const deliveryModeSchema = z.enum(["background", "foreground"]).optional();
const typeTimeoutMs = (baseMs, text) => Math.min(180_000, Math.max(baseMs, text.length * 45 + 10_000));
async function defaultResolveComputer(ctx) {
    const sandbox = await ctx.getSandbox();
    if (!isBoatSandboxSession(sandbox)) {
        throw new Error("This agent's sandbox is not a BoatSandbox session. Configure BoatSandbox in sandbox.ts or pass a custom resolveComputer callback to createBoatComputerTools().");
    }
    return { sandboxId: sandbox.sandboxId, computer: sandbox.computer };
}
async function defaultResolveCua(ctx) {
    const sandbox = await ctx.getSandbox();
    if (!isBoatSandboxSession(sandbox)) {
        throw new Error("This agent's sandbox is not a BoatSandbox session. Configure BoatSandbox in sandbox.ts or pass a custom resolveCua callback to createBoatCuaTools().");
    }
    return { sandboxId: sandbox.sandboxId, cua: sandbox.cua };
}
function formatCuaOutput(sandboxId, session, res) {
    return {
        sandboxId,
        tool: res.tool,
        session,
        data: res.data,
        ...(res.screenshot && {
            mediaType: res.screenshot.mediaType,
            screenshotBase64: res.screenshot.bytes.toString("base64"),
        }),
    };
}
function projectCuaModelOutput(output) {
    const summary = typeof output.data === "string"
        ? output.data
        : JSON.stringify(output.data);
    if (!output.screenshotBase64 || !output.mediaType) {
        return typeof output.data === "string" ? toolOutput.text(summary) : toolOutput.json(output.data);
    }
    const filePart = toolOutputPart.file(output.screenshotBase64, {
        filename: filenameForMediaType(output.tool, output.mediaType),
        mediaType: output.mediaType,
    });
    if (!toolMediaEnabled()) {
        return toolOutput.text(`${summary}\n[Screenshot captured (${output.mediaType}); inline vision requires worker toolArtifacts storage.]`);
    }
    return toolOutput.content([toolOutputPart.text(summary), filePart]);
}
/** Creates native `cua-driver` tools for a teve agent backed by a Boat sandbox. */
export function createBoatCuaTools(options = {}) {
    const resolve = options.resolveCua ?? defaultResolveCua;
    const defaultTimeoutMs = options.timeoutMs ?? 25_000;
    const cuaStatus = defineTool({
        description: "Check whether Boat's preinstalled cua-driver daemon is running on the persistent desktop, or restart cua-driver.service if unresponsive.",
        inputSchema: z.object({
            restart: z
                .boolean()
                .default(false)
                .describe("If true, restart systemd user unit cua-driver.service before checking status."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            if (input.restart) {
                await cua.restart({ signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            }
            const status = await cua.status({ signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return { sandboxId, session: cua.session, ...status };
        },
    });
    const cuaListTools = defineTool({
        description: "List all MCP tool names and summaries supported by the sandbox's installed cua-driver binary.",
        inputSchema: z.object({}),
        timeout: "2 minutes",
        execute: async (_input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const tools = await cua.listTools({ signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return { sandboxId, count: tools.length, tools };
        },
    });
    const cuaDescribe = defineTool({
        description: "Inspect the live documentation and JSON input schema for one cua-driver tool before calling it via cua_call.",
        inputSchema: z.object({
            tool: z.string().trim().min(1).max(64).describe("snake_case cua-driver tool name, e.g. browser_prepare or set_value."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { cua } = await resolve(ctx);
            const schema = await cua.describe(input.tool, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return { tool: input.tool, description: schema };
        },
    });
    const cuaListApps = defineTool({
        description: "List running and installed desktop applications on the persistent Boat machine.",
        inputSchema: z.object({}),
        timeout: "2 minutes",
        execute: async (_input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.listApps({}, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaListWindows = defineTool({
        description: "List top-level desktop windows with exact `pid`, `window_id`, `app_name`, `title`, and `bounds`.",
        inputSchema: z.object({
            app: z.string().optional().describe("Optional case-insensitive app name substring filter."),
            pid: z.number().int().positive().optional().describe("Optional PID filter."),
            on_screen_only: z.boolean().optional().describe("Only return windows currently on screen."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.listWindows(input, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaGetWindowState = defineTool({
        description: "Snapshot an exact window (`pid`, `window_id`): returns its accessibility tree (with snapshot-bound `element_token` handles) plus a grounded screenshot image. Use `since: \"latest\"` on follow-up reads to receive compact diffs.",
        inputSchema: z.object({
            pid: z.number().int().positive().describe("Target application PID from cua_list_windows."),
            window_id: z.number().int().nonnegative().describe("Target window_id from cua_list_windows."),
            query: z.string().optional().describe("Optional case-insensitive substring filter for the accessibility tree."),
            since: z.string().optional().describe('Pass "latest" or a prior snapshot_id to return only what changed.'),
            max_elements: z.number().int().min(1).max(2_000).optional(),
            max_depth: z.number().int().min(1).max(50).optional(),
            tree_format: z.enum(["markdown", "elements", "both"]).optional(),
            include_screenshot: z.boolean().default(true),
            include_accessibility_tree: z.boolean().default(true),
            screenshot_format: z.enum(["png", "jpeg"]).optional(),
            max_image_dimension: z.number().int().min(0).max(4_096).optional(),
            timeout_ms: z.number().int().min(100).max(120_000).optional(),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.getWindowState(input, {
                captureScreenshot: input.include_screenshot,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 30_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaGetDesktopState = defineTool({
        description: "Capture a full-display screenshot of the persistent desktop via cua-driver (vision-only, with exact coordinate mapping via `capture_id`).",
        inputSchema: z.object({
            max_image_dimension: z
                .number()
                .int()
                .min(0)
                .max(4_096)
                .optional()
                .describe("Optional long-edge pixel cap (0 = native resolution)."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.getDesktopState(input, {
                captureScreenshot: true,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 30_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaGetBrowserState = defineTool({
        description: "Read-only typed browser inspection through cua-driver (CDP). Mode 1 (bind): pass `pid` and `window_id` to bind a Chrome/Chromium window and get `target_id` + `tab_id`s. Mode 2 (snapshot): pass `target_id` and `tab_id` (with `snapshot_format: \"semantic_v2\"`) to read page outline, typed action `refs`, and optional viewport screenshot.",
        inputSchema: z.object({
            pid: z.number().int().positive().optional().describe("Browser PID (bind mode)."),
            window_id: z.number().int().nonnegative().optional().describe("Browser window_id (bind mode)."),
            target_id: z.string().optional().describe("Opaque browser target_id from bind mode."),
            tab_id: z.string().optional().describe("Opaque tab_id from bind mode."),
            snapshot_format: z
                .enum(["semantic_v2", "dom_refs_v1"])
                .optional()
                .describe('Snapshot contract for snapshot mode; prefer "semantic_v2".'),
            include_screenshot: z.boolean().default(false),
            query: z.string().optional().describe("Optional read-only semantic filter."),
            scope_ref: z.string().optional().describe("Optional ref whose subtree to inspect."),
            continuation: z.string().optional().describe("Opaque continuation token from a previous semantic_v2 read."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.getBrowserState(input, {
                captureScreenshot: input.include_screenshot,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 30_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaBrowserNavigate = defineTool({
        description: "Navigate an exactly-bound browser tab (`target_id`, `tab_id`) to an http(s) URL via cua-driver.",
        inputSchema: z.object({
            target_id: z.string().min(1),
            tab_id: z.string().min(1),
            url: z.url({ protocol: /^https?$/ }),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.browserNavigate(input, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaBrowserClick = defineTool({
        description: 'Click a page element by semantic `ref` (or viewport CSS `x`/`y`) in a bound browser tab via cua-driver. On Linux Chromium inside a sandbox, pass `delivery_mode: "foreground"` if trusted background input is refused.',
        inputSchema: z.object({
            target_id: z.string().min(1),
            tab_id: z.string().min(1),
            ref: z.string().optional().describe("Fresh action ref from cua_get_browser_state."),
            x: z.number().optional(),
            y: z.number().optional(),
            input_route: z.enum(["trusted", "dom_event"]).optional(),
            delivery_mode: z.enum(["background", "foreground"]).optional(),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.browserClick(input, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaBrowserType = defineTool({
        description: "Type text into an editable `ref` inside a bound browser tab via cua-driver.",
        inputSchema: z.object({
            target_id: z.string().min(1),
            tab_id: z.string().min(1),
            ref: z.string().min(1).describe("Fresh editable ref from cua_get_browser_state."),
            text: z.string().max(20_000),
            replace: z.boolean().optional().describe("Set true to replace the existing field value."),
            mode: z.enum(["insert_text", "keystrokes"]).optional(),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.browserType(input, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaClick = defineTool({
        description: "Click a native UI control via cua-driver using a fresh `element_token` from `cua_get_window_state`, or window/desktop screenshot pixel coordinates (`x`, `y`). Defaults to background delivery.",
        inputSchema: z.object({
            target: cuaTargetSchema,
            pid: z.number().int().positive().optional(),
            window_id: z.number().int().nonnegative().optional(),
            element_token: z.string().optional().describe("Fresh element handle `<snapshot_id>:<row>` from cua_get_window_state."),
            action: z.string().optional().describe("AX action: press, show_menu, pick, confirm, cancel, open, show_alternate_ui, show_default_ui."),
            x: z.number().optional(),
            y: z.number().optional(),
            button: z.enum(["left", "right", "middle"]).optional(),
            count: z.number().int().min(1).max(3).optional(),
            modifier: z.array(z.string()).optional(),
            delivery_mode: deliveryModeSchema,
            capture_id: z.string().optional(),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.click(input, { signal: ctx.abortSignal, timeoutMs: defaultTimeoutMs });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaTypeText = defineTool({
        description: "Insert text into an element (`element_token`) or focused control via cua-driver. Pass `x` and `y` without `element_token` to focus and type in one call.",
        inputSchema: z.object({
            target: cuaTargetSchema,
            pid: z.number().int().positive().optional(),
            window_id: z.number().int().nonnegative().optional(),
            element_token: z.string().optional(),
            x: z.number().optional(),
            y: z.number().optional(),
            text: z.string().min(1).max(20_000),
            delivery_mode: deliveryModeSchema,
            delay_ms: z.number().int().min(0).max(200).optional(),
        }),
        timeout: "4 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.typeText(input, { signal: ctx.abortSignal, timeoutMs: typeTimeoutMs(defaultTimeoutMs, input.text) });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaRunSteps = defineTool({
        description: "Execute a sequence of cua-driver action steps in a single round-trip, stopping at the first failure and optionally observing what changed.",
        inputSchema: z.object({
            steps: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
            pid: z.number().int().positive().optional(),
            window_id: z.number().int().nonnegative().optional(),
            app: z.string().optional(),
            window: z.string().optional(),
            delay_ms: z.number().int().min(0).max(2_000).optional(),
            delivery_mode: z.enum(["background", "foreground"]).optional(),
            foreground_fallback: z.boolean().optional(),
            observe: z.record(z.string(), z.unknown()).optional(),
        }),
        timeout: "3 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.runSteps(input, {
                captureScreenshot: Boolean(input.observe && input.observe.include_screenshot === true),
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 65_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaVerifyState = defineTool({
        description: "Deterministically wait for and verify bounded element or window predicates on one exact window via cua-driver.",
        inputSchema: z.object({
            pid: z.number().int().positive(),
            window_id: z.number().int().nonnegative(),
            expect: z.array(z.record(z.string(), z.unknown())).min(1).max(8),
            timeout_ms: z.number().int().min(0).max(10_000).optional(),
            stable_samples: z.number().int().min(1).max(5).optional(),
            include_screenshot: z.boolean().default(false),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.verifyState(input, {
                captureScreenshot: input.include_screenshot,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 30_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    const cuaCall = defineTool({
        description: "Invoke any cua-driver MCP tool by name (use `cua_list_tools` / `cua_describe` to inspect schemas) with automatic session continuity and screenshot extraction.",
        inputSchema: z.object({
            tool: z.string().trim().min(1).max(64).describe("snake_case cua-driver tool name."),
            args: z.record(z.string(), z.unknown()).default({}).describe("JSON arguments object for the cua-driver tool."),
            captureScreenshot: z
                .boolean()
                .optional()
                .describe("Override automatic screenshot capture via --screenshot-out-file."),
        }),
        timeout: "3 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, cua } = await resolve(ctx);
            const res = await cua.call(input.tool, input.args, {
                captureScreenshot: input.captureScreenshot,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(defaultTimeoutMs, 30_000),
            });
            return formatCuaOutput(sandboxId, cua.session, res);
        },
        toModelOutput: projectCuaModelOutput,
    });
    return {
        cua_status: cuaStatus,
        cua_list_tools: cuaListTools,
        cua_describe: cuaDescribe,
        cua_list_apps: cuaListApps,
        cua_list_windows: cuaListWindows,
        cua_get_window_state: cuaGetWindowState,
        cua_get_desktop_state: cuaGetDesktopState,
        cua_get_browser_state: cuaGetBrowserState,
        cua_browser_navigate: cuaBrowserNavigate,
        cua_browser_click: cuaBrowserClick,
        cua_browser_type: cuaBrowserType,
        cua_click: cuaClick,
        cua_type_text: cuaTypeText,
        cua_run_steps: cuaRunSteps,
        cua_verify_state: cuaVerifyState,
        cua_call: cuaCall,
    };
}
/** Creates the classic pixel/coordinate desktop computer-use tool set for a teve agent. */
export function createBoatComputerTools(options = {}) {
    const resolve = options.resolveComputer ?? defaultResolveComputer;
    const actionTimeoutMs = options.actionTimeoutMs ?? 15_000;
    const screenshotTimeoutMs = options.screenshotTimeoutMs ?? 25_000;
    const computerScreenshot = defineTool({
        description: "Capture a screenshot of the persistent visual Linux desktop. Returns the image (on vision-capable models when worker artifact storage is configured), desktop dimensions in pixels, and the active window title. Call this before clicking or typing so you can see the current screen.",
        inputSchema: z.object({
            maxWidth: z
                .number()
                .int()
                .min(320)
                .max(3_840)
                .optional()
                .describe("Optional maximum width/long-edge in pixels to downscale the screenshot."),
            quality: z
                .number()
                .int()
                .min(30)
                .max(95)
                .optional()
                .describe("JPEG quality between 30 and 95 (X11 backend). Default: 80."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { sandboxId, computer } = await resolve(ctx);
            const shot = await computer.screenshot({
                display: options.display,
                maxWidth: input.maxWidth ?? options.screenshotMaxWidth,
                quality: input.quality ?? options.screenshotQuality ?? 80,
                signal: ctx.abortSignal,
                timeoutMs: screenshotTimeoutMs,
            });
            return {
                sandboxId,
                width: shot.width,
                height: shot.height,
                activeWindow: shot.activeWindow,
                ...(shot.captureId !== undefined && { captureId: shot.captureId }),
                mediaType: shot.mediaType,
                screenshotBase64: shot.bytes.toString("base64"),
            };
        },
        toModelOutput(output) {
            const windowNote = output.activeWindow ? ` Active window: "${output.activeWindow}".` : "";
            const summary = `Desktop screenshot captured (${output.width}×${output.height}px).${windowNote}`;
            const filePart = toolOutputPart.file(output.screenshotBase64, {
                filename: filenameForMediaType("desktop", output.mediaType),
                mediaType: output.mediaType,
            });
            if (!toolMediaEnabled()) {
                return toolOutput.text(`${summary} Inline screenshot vision requires worker toolArtifacts storage.`);
            }
            return toolOutput.content([toolOutputPart.text(summary), filePart]);
        },
    });
    const computerGetScreenSize = defineTool({
        description: "Return the width and height of the visual desktop in pixels.",
        inputSchema: z.object({}),
        timeout: "2 minutes",
        execute: async (_input, ctx) => {
            const { computer } = await resolve(ctx);
            return await computer.getScreenSize({
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
        },
    });
    const computerClick = defineTool({
        description: "Click on the visual desktop at pixel coordinates (x, y).",
        inputSchema: z.object({
            x: coord.describe("Horizontal pixel coordinate from the left edge."),
            y: coord.describe("Vertical pixel coordinate from the top edge."),
            button: z
                .enum(["left", "middle", "right"])
                .default("left")
                .describe("Mouse button to click. Default: left."),
            clicks: z
                .number()
                .int()
                .min(1)
                .max(3)
                .default(1)
                .describe("Number of clicks (1 = single, 2 = double, 3 = triple)."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.click(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, x: input.x, y: input.y, button: input.button, clicks: input.clicks };
        },
    });
    const computerMove = defineTool({
        description: "Move the mouse pointer on the visual desktop to pixel coordinates (x, y) without clicking (useful for hover menus).",
        inputSchema: z.object({
            x: coord.describe("Horizontal pixel coordinate."),
            y: coord.describe("Vertical pixel coordinate."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.move(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, x: input.x, y: input.y };
        },
    });
    const computerDrag = defineTool({
        description: "Press a mouse button at (x, y), drag to (toX, toY), and release.",
        inputSchema: z.object({
            x: coord.describe("Start horizontal pixel coordinate."),
            y: coord.describe("Start vertical pixel coordinate."),
            toX: coord.describe("End horizontal pixel coordinate."),
            toY: coord.describe("End vertical pixel coordinate."),
            button: z.enum(["left", "middle", "right"]).default("left").describe("Mouse button to hold while dragging."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.drag(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return {
                ok: true,
                from: { x: input.x, y: input.y },
                to: { x: input.toX, y: input.toY },
                button: input.button,
            };
        },
    });
    const computerType = defineTool({
        description: "Type text into the currently focused field on the visual desktop (supports full Unicode).",
        inputSchema: z.object({
            text: z.string().min(1).max(20_000).describe("The text to enter into the focused input."),
        }),
        timeout: "4 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.type(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: typeTimeoutMs(actionTimeoutMs, input.text),
            });
            return { ok: true, length: input.text.length };
        },
    });
    const computerKey = defineTool({
        description: 'Press a key or key combination on the visual desktop (e.g. "Return", "Tab", "Escape", "BackSpace", "ctrl+l", "ctrl+a", "Page_Down").',
        inputSchema: z.object({
            key: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .describe("Key name or combination such as Return, Tab, Escape, or ctrl+l."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.key(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, key: input.key };
        },
    });
    const computerScroll = defineTool({
        description: "Scroll the mouse wheel at (x, y) on the visual desktop.",
        inputSchema: z.object({
            x: coord.describe("Horizontal pixel coordinate to scroll at."),
            y: coord.describe("Vertical pixel coordinate to scroll at."),
            direction: z.enum(["up", "down", "left", "right"]).describe("Scroll direction."),
            amount: z
                .number()
                .int()
                .min(1)
                .max(20)
                .default(3)
                .describe("Number of scroll wheel steps (1–20). Default: 3."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.scroll(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, x: input.x, y: input.y, direction: input.direction, amount: input.amount };
        },
    });
    const computerOpenUrl = defineTool({
        description: "Open an HTTP or HTTPS URL in the default browser on the visual desktop.",
        inputSchema: z.object({
            url: z.url({ protocol: /^https?$/ }).describe("The HTTP or HTTPS URL to open."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.openUrl(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: Math.max(actionTimeoutMs, 20_000),
            });
            return { ok: true, url: input.url };
        },
    });
    const computerListWindows = defineTool({
        description: "List visible top-level windows on the visual desktop with their numeric window IDs and titles.",
        inputSchema: z.object({}),
        timeout: "2 minutes",
        execute: async (_input, ctx) => {
            const { computer } = await resolve(ctx);
            const windows = await computer.listWindows({
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { windows };
        },
    });
    const computerFocusWindow = defineTool({
        description: "Focus and raise a desktop window by its numeric window ID (from computer_list_windows).",
        inputSchema: z.object({
            windowId: z.number().int().positive().max(2_147_483_647).describe("Numeric window ID."),
            pid: z.number().int().positive().optional().describe("Optional PID (used when backed by cua-driver)."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.focusWindow(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, windowId: input.windowId };
        },
    });
    const computerReadClipboard = defineTool({
        description: "Read the current UTF-8 text from the visual desktop clipboard.",
        inputSchema: z.object({}),
        timeout: "2 minutes",
        execute: async (_input, ctx) => {
            const { computer } = await resolve(ctx);
            const text = await computer.readClipboard({
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { text };
        },
    });
    const computerWriteClipboard = defineTool({
        description: "Write UTF-8 text to the visual desktop clipboard.",
        inputSchema: z.object({
            text: z.string().min(1).max(20_000).describe("The text to place on the clipboard."),
        }),
        timeout: "2 minutes",
        execute: async (input, ctx) => {
            const { computer } = await resolve(ctx);
            await computer.writeClipboard(input, {
                display: options.display,
                signal: ctx.abortSignal,
                timeoutMs: actionTimeoutMs,
            });
            return { ok: true, length: input.text.length };
        },
    });
    return {
        computer_screenshot: computerScreenshot,
        computer_get_screen_size: computerGetScreenSize,
        computer_click: computerClick,
        computer_move: computerMove,
        computer_drag: computerDrag,
        computer_type: computerType,
        computer_key: computerKey,
        computer_scroll: computerScroll,
        computer_open_url: computerOpenUrl,
        computer_list_windows: computerListWindows,
        computer_focus_window: computerFocusWindow,
        computer_read_clipboard: computerReadClipboard,
        computer_write_clipboard: computerWriteClipboard,
    };
}
/** Default Boat `cua-driver` tool set backed by `ctx.getSandbox()`. */
export const boatCuaTools = createBoatCuaTools();
export const cuaStatus = boatCuaTools.cua_status;
export const cuaListTools = boatCuaTools.cua_list_tools;
export const cuaDescribe = boatCuaTools.cua_describe;
export const cuaListApps = boatCuaTools.cua_list_apps;
export const cuaListWindows = boatCuaTools.cua_list_windows;
export const cuaGetWindowState = boatCuaTools.cua_get_window_state;
export const cuaGetDesktopState = boatCuaTools.cua_get_desktop_state;
export const cuaGetBrowserState = boatCuaTools.cua_get_browser_state;
export const cuaBrowserNavigate = boatCuaTools.cua_browser_navigate;
export const cuaBrowserClick = boatCuaTools.cua_browser_click;
export const cuaBrowserType = boatCuaTools.cua_browser_type;
export const cuaClick = boatCuaTools.cua_click;
export const cuaTypeText = boatCuaTools.cua_type_text;
export const cuaRunSteps = boatCuaTools.cua_run_steps;
export const cuaVerifyState = boatCuaTools.cua_verify_state;
export const cuaCall = boatCuaTools.cua_call;
/** Default Boat computer-use tool set backed by `ctx.getSandbox()`. */
export const boatComputerTools = createBoatComputerTools();
export const computerScreenshot = boatComputerTools.computer_screenshot;
export const computerGetScreenSize = boatComputerTools.computer_get_screen_size;
export const computerClick = boatComputerTools.computer_click;
export const computerMove = boatComputerTools.computer_move;
export const computerDrag = boatComputerTools.computer_drag;
export const computerType = boatComputerTools.computer_type;
export const computerKey = boatComputerTools.computer_key;
export const computerScroll = boatComputerTools.computer_scroll;
export const computerOpenUrl = boatComputerTools.computer_open_url;
export const computerListWindows = boatComputerTools.computer_list_windows;
export const computerFocusWindow = boatComputerTools.computer_focus_window;
export const computerReadClipboard = boatComputerTools.computer_read_clipboard;
export const computerWriteClipboard = boatComputerTools.computer_write_clipboard;
