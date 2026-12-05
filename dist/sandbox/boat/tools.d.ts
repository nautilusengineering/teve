import { type ToolContext } from "../../define.js";
import type { BoatComputerController } from "./computer.js";
import type { BoatCuaDriver, BoatCuaImageMediaType } from "./cua.js";
export interface ResolvedBoatComputer {
    readonly sandboxId: string;
    readonly computer: BoatComputerController;
}
export interface ResolvedBoatCua {
    readonly sandboxId: string;
    readonly cua: BoatCuaDriver;
}
export interface CreateBoatComputerToolsOptions {
    /**
     * Resolves the Boat desktop controller for a tool call.
     * Defaults to reading `ctx.getSandbox()` and requiring a {@link BoatSandboxSession}.
     */
    readonly resolveComputer?: (ctx: ToolContext) => Promise<ResolvedBoatComputer>;
    readonly screenshotQuality?: number;
    readonly screenshotMaxWidth?: number;
    readonly display?: string;
    readonly actionTimeoutMs?: number;
    readonly screenshotTimeoutMs?: number;
}
export interface CreateBoatCuaToolsOptions {
    /**
     * Resolves the Boat `cua-driver` controller for a tool call.
     * Defaults to reading `ctx.getSandbox()` and requiring a {@link BoatSandboxSession}.
     */
    readonly resolveCua?: (ctx: ToolContext) => Promise<ResolvedBoatCua>;
    readonly timeoutMs?: number;
}
export interface ComputerScreenshotOutput {
    readonly sandboxId: string;
    readonly width: number;
    readonly height: number;
    readonly activeWindow: string;
    readonly captureId?: string;
    readonly mediaType: BoatCuaImageMediaType;
    readonly screenshotBase64: string;
}
export interface CuaToolOutput {
    readonly sandboxId: string;
    readonly tool: string;
    readonly session: string;
    readonly data: unknown;
    readonly mediaType?: BoatCuaImageMediaType;
    readonly screenshotBase64?: string;
}
/**
 * Reusable system-prompt guidance for agents using `computer_*` pixel tools on
 * a persistent Boat visual desktop.
 */
export declare const BOAT_COMPUTER_INSTRUCTIONS = "## Visual computer\n\nYou are bound to a persistent Linux desktop machine (hosted on Boat) with a graphical display, web browser, and filesystem that persists across sessions and sleeps.\n\n- Use your `computer_*` tools when a task requires interacting with a web dashboard, GUI application, or maintaining a signed-in browser session.\n- Always start GUI work with `computer_screenshot` (or `computer_open_url` followed by `computer_screenshot`) so you can see the live layout and pixel coordinates before clicking or typing.\n- Coordinates are desktop pixels matching the dimensions reported by `computer_screenshot` and `computer_get_screen_size`.\n- Never guess passwords or attempt to solve or bypass a CAPTCHA, 2FA challenge, or sign-in gate yourself. Instead, use `ask_question` to ask a teammate to open the live desktop viewer, take control, complete sign-in or verification directly, and reply once ready.";
/**
 * Reusable system-prompt guidance for agents driving Boat's preinstalled
 * `cua-driver` daemon (accessibility-first GUI + typed CDP browser automation).
 */
export declare const BOAT_CUA_INSTRUCTIONS = "## Visual computer (Cua Driver)\n\nYou are bound to a persistent Linux desktop machine (hosted on Boat) running `cua-driver` (`/opt/ascii/cua-driver/cua-driver` over `/run/ascii-cua/driver.sock`). Browser sessions, logins, and files persist across sleeps and threads.\n\n- Prefer semantic targeting over raw coordinates:\n  1. Discover targets with `cua_list_windows` / `cua_list_apps`.\n  2. For Chromium/Chrome web pages, bind the browser window with `cua_get_browser_state({ pid, window_id })`, snapshot with `snapshot_format: \"semantic_v2\"`, and act with `cua_browser_navigate`, `cua_browser_click`, and `cua_browser_type` using fresh `ref` values.\n  3. For native GUI windows (e.g. desktop applications, dialogs, browser chrome), snapshot with `cua_get_window_state({ pid, window_id })` and act using fresh `element_token` handles (or window-local screenshot pixels when an element is missing from the accessibility tree). Re-read with `since: \"latest\"` to verify changes cheaply.\n  4. Use `cua_get_desktop_state` and `target: { kind: \"desktop\", display_id: \"primary\" }` only when exact-window targeting is unavailable.\n- Keep background delivery by default; inside a dedicated Boat sandbox, pass `delivery_mode: \"foreground\"` when a Linux Chromium tab or widget requires foreground focus to accept trusted input.\n- Use `cua_describe` + `cua_call` to inspect or invoke any additional `cua-driver` tool (such as `browser_prepare`, `browser_select`, `browser_dialog`, `launch_app`, `set_value`, `invoke_menu`, or `zoom`).\n- Never guess passwords or attempt to solve or bypass a CAPTCHA, 2FA challenge, or sign-in gate yourself. Instead, use `ask_question` to ask a teammate to open the live desktop viewer, take control, complete sign-in or verification directly, and reply once ready.";
/** Creates native `cua-driver` tools for a teve agent backed by a Boat sandbox. */
export declare function createBoatCuaTools(options?: CreateBoatCuaToolsOptions): {
    cua_status: import("../../define.js").ToolDefinition<{
        restart: boolean;
    }, {
        available: boolean;
        running: boolean;
        binary: string | null;
        socket: string | null;
        output: string;
        sandboxId: string;
        session: string;
    }>;
    cua_list_tools: import("../../define.js").ToolDefinition<Record<string, never>, {
        sandboxId: string;
        count: number;
        tools: import("./cua.js").BoatCuaToolSummary[];
    }>;
    cua_describe: import("../../define.js").ToolDefinition<{
        tool: string;
    }, {
        tool: string;
        description: string;
    }>;
    cua_list_apps: import("../../define.js").ToolDefinition<Record<string, never>, CuaToolOutput>;
    cua_list_windows: import("../../define.js").ToolDefinition<{
        app?: string | undefined;
        pid?: number | undefined;
        on_screen_only?: boolean | undefined;
    }, CuaToolOutput>;
    cua_get_window_state: import("../../define.js").ToolDefinition<{
        pid: number;
        window_id: number;
        query?: string | undefined;
        since?: string | undefined;
        max_elements?: number | undefined;
        max_depth?: number | undefined;
        tree_format?: "both" | "elements" | "markdown" | undefined;
        include_screenshot: boolean;
        include_accessibility_tree: boolean;
        screenshot_format?: "jpeg" | "png" | undefined;
        max_image_dimension?: number | undefined;
        timeout_ms?: number | undefined;
    }, CuaToolOutput>;
    cua_get_desktop_state: import("../../define.js").ToolDefinition<{
        max_image_dimension?: number | undefined;
    }, CuaToolOutput>;
    cua_get_browser_state: import("../../define.js").ToolDefinition<{
        pid?: number | undefined;
        window_id?: number | undefined;
        target_id?: string | undefined;
        tab_id?: string | undefined;
        snapshot_format?: "dom_refs_v1" | "semantic_v2" | undefined;
        include_screenshot: boolean;
        query?: string | undefined;
        scope_ref?: string | undefined;
        continuation?: string | undefined;
    }, CuaToolOutput>;
    cua_browser_navigate: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        url: string;
    }, CuaToolOutput>;
    cua_browser_click: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        ref?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        input_route?: "dom_event" | "trusted" | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
    }, CuaToolOutput>;
    cua_browser_type: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        ref: string;
        text: string;
        replace?: boolean | undefined;
        mode?: "insert_text" | "keystrokes" | undefined;
    }, CuaToolOutput>;
    cua_click: import("../../define.js").ToolDefinition<{
        target?: {
            kind: "window";
            pid: number;
            window_id: number;
        } | {
            kind: "desktop";
            display_id: string;
        } | undefined;
        pid?: number | undefined;
        window_id?: number | undefined;
        element_token?: string | undefined;
        action?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        button?: "left" | "middle" | "right" | undefined;
        count?: number | undefined;
        modifier?: string[] | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
        capture_id?: string | undefined;
    }, CuaToolOutput>;
    cua_type_text: import("../../define.js").ToolDefinition<{
        target?: {
            kind: "window";
            pid: number;
            window_id: number;
        } | {
            kind: "desktop";
            display_id: string;
        } | undefined;
        pid?: number | undefined;
        window_id?: number | undefined;
        element_token?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        text: string;
        delivery_mode?: "background" | "foreground" | undefined;
        delay_ms?: number | undefined;
    }, CuaToolOutput>;
    cua_run_steps: import("../../define.js").ToolDefinition<{
        steps: Record<string, unknown>[];
        pid?: number | undefined;
        window_id?: number | undefined;
        app?: string | undefined;
        window?: string | undefined;
        delay_ms?: number | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
        foreground_fallback?: boolean | undefined;
        observe?: Record<string, unknown> | undefined;
    }, CuaToolOutput>;
    cua_verify_state: import("../../define.js").ToolDefinition<{
        pid: number;
        window_id: number;
        expect: Record<string, unknown>[];
        timeout_ms?: number | undefined;
        stable_samples?: number | undefined;
        include_screenshot: boolean;
    }, CuaToolOutput>;
    cua_call: import("../../define.js").ToolDefinition<{
        tool: string;
        args: Record<string, unknown>;
        captureScreenshot?: boolean | undefined;
    }, CuaToolOutput>;
};
/** Creates the classic pixel/coordinate desktop computer-use tool set for a teve agent. */
export declare function createBoatComputerTools(options?: CreateBoatComputerToolsOptions): {
    computer_screenshot: import("../../define.js").ToolDefinition<{
        maxWidth?: number | undefined;
        quality?: number | undefined;
    }, ComputerScreenshotOutput>;
    computer_get_screen_size: import("../../define.js").ToolDefinition<Record<string, never>, import("./computer.js").BoatScreenSize>;
    computer_click: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        button: "left" | "middle" | "right";
        clicks: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
        button: "left" | "middle" | "right";
        clicks: number;
    }>;
    computer_move: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
    }>;
    computer_drag: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        toX: number;
        toY: number;
        button: "left" | "middle" | "right";
    }, {
        ok: boolean;
        from: {
            x: number;
            y: number;
        };
        to: {
            x: number;
            y: number;
        };
        button: "left" | "middle" | "right";
    }>;
    computer_type: import("../../define.js").ToolDefinition<{
        text: string;
    }, {
        ok: boolean;
        length: number;
    }>;
    computer_key: import("../../define.js").ToolDefinition<{
        key: string;
    }, {
        ok: boolean;
        key: string;
    }>;
    computer_scroll: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        direction: "down" | "left" | "right" | "up";
        amount: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
        direction: "down" | "left" | "right" | "up";
        amount: number;
    }>;
    computer_open_url: import("../../define.js").ToolDefinition<{
        url: string;
    }, {
        ok: boolean;
        url: string;
    }>;
    computer_list_windows: import("../../define.js").ToolDefinition<Record<string, never>, {
        windows: import("./computer.js").BoatDesktopWindow[];
    }>;
    computer_focus_window: import("../../define.js").ToolDefinition<{
        windowId: number;
        pid?: number | undefined;
    }, {
        ok: boolean;
        windowId: number;
    }>;
    computer_read_clipboard: import("../../define.js").ToolDefinition<Record<string, never>, {
        text: string;
    }>;
    computer_write_clipboard: import("../../define.js").ToolDefinition<{
        text: string;
    }, {
        ok: boolean;
        length: number;
    }>;
};
/** Default Boat `cua-driver` tool set backed by `ctx.getSandbox()`. */
export declare const boatCuaTools: {
    cua_status: import("../../define.js").ToolDefinition<{
        restart: boolean;
    }, {
        available: boolean;
        running: boolean;
        binary: string | null;
        socket: string | null;
        output: string;
        sandboxId: string;
        session: string;
    }>;
    cua_list_tools: import("../../define.js").ToolDefinition<Record<string, never>, {
        sandboxId: string;
        count: number;
        tools: import("./cua.js").BoatCuaToolSummary[];
    }>;
    cua_describe: import("../../define.js").ToolDefinition<{
        tool: string;
    }, {
        tool: string;
        description: string;
    }>;
    cua_list_apps: import("../../define.js").ToolDefinition<Record<string, never>, CuaToolOutput>;
    cua_list_windows: import("../../define.js").ToolDefinition<{
        app?: string | undefined;
        pid?: number | undefined;
        on_screen_only?: boolean | undefined;
    }, CuaToolOutput>;
    cua_get_window_state: import("../../define.js").ToolDefinition<{
        pid: number;
        window_id: number;
        query?: string | undefined;
        since?: string | undefined;
        max_elements?: number | undefined;
        max_depth?: number | undefined;
        tree_format?: "both" | "elements" | "markdown" | undefined;
        include_screenshot: boolean;
        include_accessibility_tree: boolean;
        screenshot_format?: "jpeg" | "png" | undefined;
        max_image_dimension?: number | undefined;
        timeout_ms?: number | undefined;
    }, CuaToolOutput>;
    cua_get_desktop_state: import("../../define.js").ToolDefinition<{
        max_image_dimension?: number | undefined;
    }, CuaToolOutput>;
    cua_get_browser_state: import("../../define.js").ToolDefinition<{
        pid?: number | undefined;
        window_id?: number | undefined;
        target_id?: string | undefined;
        tab_id?: string | undefined;
        snapshot_format?: "dom_refs_v1" | "semantic_v2" | undefined;
        include_screenshot: boolean;
        query?: string | undefined;
        scope_ref?: string | undefined;
        continuation?: string | undefined;
    }, CuaToolOutput>;
    cua_browser_navigate: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        url: string;
    }, CuaToolOutput>;
    cua_browser_click: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        ref?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        input_route?: "dom_event" | "trusted" | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
    }, CuaToolOutput>;
    cua_browser_type: import("../../define.js").ToolDefinition<{
        target_id: string;
        tab_id: string;
        ref: string;
        text: string;
        replace?: boolean | undefined;
        mode?: "insert_text" | "keystrokes" | undefined;
    }, CuaToolOutput>;
    cua_click: import("../../define.js").ToolDefinition<{
        target?: {
            kind: "window";
            pid: number;
            window_id: number;
        } | {
            kind: "desktop";
            display_id: string;
        } | undefined;
        pid?: number | undefined;
        window_id?: number | undefined;
        element_token?: string | undefined;
        action?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        button?: "left" | "middle" | "right" | undefined;
        count?: number | undefined;
        modifier?: string[] | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
        capture_id?: string | undefined;
    }, CuaToolOutput>;
    cua_type_text: import("../../define.js").ToolDefinition<{
        target?: {
            kind: "window";
            pid: number;
            window_id: number;
        } | {
            kind: "desktop";
            display_id: string;
        } | undefined;
        pid?: number | undefined;
        window_id?: number | undefined;
        element_token?: string | undefined;
        x?: number | undefined;
        y?: number | undefined;
        text: string;
        delivery_mode?: "background" | "foreground" | undefined;
        delay_ms?: number | undefined;
    }, CuaToolOutput>;
    cua_run_steps: import("../../define.js").ToolDefinition<{
        steps: Record<string, unknown>[];
        pid?: number | undefined;
        window_id?: number | undefined;
        app?: string | undefined;
        window?: string | undefined;
        delay_ms?: number | undefined;
        delivery_mode?: "background" | "foreground" | undefined;
        foreground_fallback?: boolean | undefined;
        observe?: Record<string, unknown> | undefined;
    }, CuaToolOutput>;
    cua_verify_state: import("../../define.js").ToolDefinition<{
        pid: number;
        window_id: number;
        expect: Record<string, unknown>[];
        timeout_ms?: number | undefined;
        stable_samples?: number | undefined;
        include_screenshot: boolean;
    }, CuaToolOutput>;
    cua_call: import("../../define.js").ToolDefinition<{
        tool: string;
        args: Record<string, unknown>;
        captureScreenshot?: boolean | undefined;
    }, CuaToolOutput>;
};
export declare const cuaStatus: import("../../define.js").ToolDefinition<{
    restart: boolean;
}, {
    available: boolean;
    running: boolean;
    binary: string | null;
    socket: string | null;
    output: string;
    sandboxId: string;
    session: string;
}>;
export declare const cuaListTools: import("../../define.js").ToolDefinition<Record<string, never>, {
    sandboxId: string;
    count: number;
    tools: import("./cua.js").BoatCuaToolSummary[];
}>;
export declare const cuaDescribe: import("../../define.js").ToolDefinition<{
    tool: string;
}, {
    tool: string;
    description: string;
}>;
export declare const cuaListApps: import("../../define.js").ToolDefinition<Record<string, never>, CuaToolOutput>;
export declare const cuaListWindows: import("../../define.js").ToolDefinition<{
    app?: string | undefined;
    pid?: number | undefined;
    on_screen_only?: boolean | undefined;
}, CuaToolOutput>;
export declare const cuaGetWindowState: import("../../define.js").ToolDefinition<{
    pid: number;
    window_id: number;
    query?: string | undefined;
    since?: string | undefined;
    max_elements?: number | undefined;
    max_depth?: number | undefined;
    tree_format?: "both" | "elements" | "markdown" | undefined;
    include_screenshot: boolean;
    include_accessibility_tree: boolean;
    screenshot_format?: "jpeg" | "png" | undefined;
    max_image_dimension?: number | undefined;
    timeout_ms?: number | undefined;
}, CuaToolOutput>;
export declare const cuaGetDesktopState: import("../../define.js").ToolDefinition<{
    max_image_dimension?: number | undefined;
}, CuaToolOutput>;
export declare const cuaGetBrowserState: import("../../define.js").ToolDefinition<{
    pid?: number | undefined;
    window_id?: number | undefined;
    target_id?: string | undefined;
    tab_id?: string | undefined;
    snapshot_format?: "dom_refs_v1" | "semantic_v2" | undefined;
    include_screenshot: boolean;
    query?: string | undefined;
    scope_ref?: string | undefined;
    continuation?: string | undefined;
}, CuaToolOutput>;
export declare const cuaBrowserNavigate: import("../../define.js").ToolDefinition<{
    target_id: string;
    tab_id: string;
    url: string;
}, CuaToolOutput>;
export declare const cuaBrowserClick: import("../../define.js").ToolDefinition<{
    target_id: string;
    tab_id: string;
    ref?: string | undefined;
    x?: number | undefined;
    y?: number | undefined;
    input_route?: "dom_event" | "trusted" | undefined;
    delivery_mode?: "background" | "foreground" | undefined;
}, CuaToolOutput>;
export declare const cuaBrowserType: import("../../define.js").ToolDefinition<{
    target_id: string;
    tab_id: string;
    ref: string;
    text: string;
    replace?: boolean | undefined;
    mode?: "insert_text" | "keystrokes" | undefined;
}, CuaToolOutput>;
export declare const cuaClick: import("../../define.js").ToolDefinition<{
    target?: {
        kind: "window";
        pid: number;
        window_id: number;
    } | {
        kind: "desktop";
        display_id: string;
    } | undefined;
    pid?: number | undefined;
    window_id?: number | undefined;
    element_token?: string | undefined;
    action?: string | undefined;
    x?: number | undefined;
    y?: number | undefined;
    button?: "left" | "middle" | "right" | undefined;
    count?: number | undefined;
    modifier?: string[] | undefined;
    delivery_mode?: "background" | "foreground" | undefined;
    capture_id?: string | undefined;
}, CuaToolOutput>;
export declare const cuaTypeText: import("../../define.js").ToolDefinition<{
    target?: {
        kind: "window";
        pid: number;
        window_id: number;
    } | {
        kind: "desktop";
        display_id: string;
    } | undefined;
    pid?: number | undefined;
    window_id?: number | undefined;
    element_token?: string | undefined;
    x?: number | undefined;
    y?: number | undefined;
    text: string;
    delivery_mode?: "background" | "foreground" | undefined;
    delay_ms?: number | undefined;
}, CuaToolOutput>;
export declare const cuaRunSteps: import("../../define.js").ToolDefinition<{
    steps: Record<string, unknown>[];
    pid?: number | undefined;
    window_id?: number | undefined;
    app?: string | undefined;
    window?: string | undefined;
    delay_ms?: number | undefined;
    delivery_mode?: "background" | "foreground" | undefined;
    foreground_fallback?: boolean | undefined;
    observe?: Record<string, unknown> | undefined;
}, CuaToolOutput>;
export declare const cuaVerifyState: import("../../define.js").ToolDefinition<{
    pid: number;
    window_id: number;
    expect: Record<string, unknown>[];
    timeout_ms?: number | undefined;
    stable_samples?: number | undefined;
    include_screenshot: boolean;
}, CuaToolOutput>;
export declare const cuaCall: import("../../define.js").ToolDefinition<{
    tool: string;
    args: Record<string, unknown>;
    captureScreenshot?: boolean | undefined;
}, CuaToolOutput>;
/** Default Boat computer-use tool set backed by `ctx.getSandbox()`. */
export declare const boatComputerTools: {
    computer_screenshot: import("../../define.js").ToolDefinition<{
        maxWidth?: number | undefined;
        quality?: number | undefined;
    }, ComputerScreenshotOutput>;
    computer_get_screen_size: import("../../define.js").ToolDefinition<Record<string, never>, import("./computer.js").BoatScreenSize>;
    computer_click: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        button: "left" | "middle" | "right";
        clicks: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
        button: "left" | "middle" | "right";
        clicks: number;
    }>;
    computer_move: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
    }>;
    computer_drag: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        toX: number;
        toY: number;
        button: "left" | "middle" | "right";
    }, {
        ok: boolean;
        from: {
            x: number;
            y: number;
        };
        to: {
            x: number;
            y: number;
        };
        button: "left" | "middle" | "right";
    }>;
    computer_type: import("../../define.js").ToolDefinition<{
        text: string;
    }, {
        ok: boolean;
        length: number;
    }>;
    computer_key: import("../../define.js").ToolDefinition<{
        key: string;
    }, {
        ok: boolean;
        key: string;
    }>;
    computer_scroll: import("../../define.js").ToolDefinition<{
        x: number;
        y: number;
        direction: "down" | "left" | "right" | "up";
        amount: number;
    }, {
        ok: boolean;
        x: number;
        y: number;
        direction: "down" | "left" | "right" | "up";
        amount: number;
    }>;
    computer_open_url: import("../../define.js").ToolDefinition<{
        url: string;
    }, {
        ok: boolean;
        url: string;
    }>;
    computer_list_windows: import("../../define.js").ToolDefinition<Record<string, never>, {
        windows: import("./computer.js").BoatDesktopWindow[];
    }>;
    computer_focus_window: import("../../define.js").ToolDefinition<{
        windowId: number;
        pid?: number | undefined;
    }, {
        ok: boolean;
        windowId: number;
    }>;
    computer_read_clipboard: import("../../define.js").ToolDefinition<Record<string, never>, {
        text: string;
    }>;
    computer_write_clipboard: import("../../define.js").ToolDefinition<{
        text: string;
    }, {
        ok: boolean;
        length: number;
    }>;
};
export declare const computerScreenshot: import("../../define.js").ToolDefinition<{
    maxWidth?: number | undefined;
    quality?: number | undefined;
}, ComputerScreenshotOutput>;
export declare const computerGetScreenSize: import("../../define.js").ToolDefinition<Record<string, never>, import("./computer.js").BoatScreenSize>;
export declare const computerClick: import("../../define.js").ToolDefinition<{
    x: number;
    y: number;
    button: "left" | "middle" | "right";
    clicks: number;
}, {
    ok: boolean;
    x: number;
    y: number;
    button: "left" | "middle" | "right";
    clicks: number;
}>;
export declare const computerMove: import("../../define.js").ToolDefinition<{
    x: number;
    y: number;
}, {
    ok: boolean;
    x: number;
    y: number;
}>;
export declare const computerDrag: import("../../define.js").ToolDefinition<{
    x: number;
    y: number;
    toX: number;
    toY: number;
    button: "left" | "middle" | "right";
}, {
    ok: boolean;
    from: {
        x: number;
        y: number;
    };
    to: {
        x: number;
        y: number;
    };
    button: "left" | "middle" | "right";
}>;
export declare const computerType: import("../../define.js").ToolDefinition<{
    text: string;
}, {
    ok: boolean;
    length: number;
}>;
export declare const computerKey: import("../../define.js").ToolDefinition<{
    key: string;
}, {
    ok: boolean;
    key: string;
}>;
export declare const computerScroll: import("../../define.js").ToolDefinition<{
    x: number;
    y: number;
    direction: "down" | "left" | "right" | "up";
    amount: number;
}, {
    ok: boolean;
    x: number;
    y: number;
    direction: "down" | "left" | "right" | "up";
    amount: number;
}>;
export declare const computerOpenUrl: import("../../define.js").ToolDefinition<{
    url: string;
}, {
    ok: boolean;
    url: string;
}>;
export declare const computerListWindows: import("../../define.js").ToolDefinition<Record<string, never>, {
    windows: import("./computer.js").BoatDesktopWindow[];
}>;
export declare const computerFocusWindow: import("../../define.js").ToolDefinition<{
    windowId: number;
    pid?: number | undefined;
}, {
    ok: boolean;
    windowId: number;
}>;
export declare const computerReadClipboard: import("../../define.js").ToolDefinition<Record<string, never>, {
    text: string;
}>;
export declare const computerWriteClipboard: import("../../define.js").ToolDefinition<{
    text: string;
}, {
    ok: boolean;
    length: number;
}>;
