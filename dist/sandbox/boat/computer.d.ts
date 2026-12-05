import { shellQuote } from "../../vendor/eve/shared/shell-quote.js";
import { type BoatClient } from "./client.js";
import type { BoatCuaDriver, BoatCuaImageMediaType } from "./cua.js";
declare const BUTTON_MAP: {
    readonly left: 1;
    readonly middle: 2;
    readonly right: 3;
};
declare const SCROLL_MAP: {
    readonly up: 4;
    readonly down: 5;
    readonly left: 6;
    readonly right: 7;
};
export type BoatComputerBackend = "auto" | "cua-driver" | "x11";
export type BoatMouseButton = keyof typeof BUTTON_MAP;
export type BoatScrollDirection = keyof typeof SCROLL_MAP;
export interface BoatScreenSize {
    readonly width: number;
    readonly height: number;
    readonly scaleFactor?: number;
}
export interface BoatDesktopWindow {
    readonly id: number;
    readonly title: string;
    readonly pid?: number;
    readonly appName?: string;
}
export interface BoatScreenshotOptions {
    readonly maxWidth?: number;
    readonly quality?: number;
    /** Maximum accepted screenshot bytes. Default: 8 MiB. */
    readonly maxBytes?: number;
    readonly display?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}
export interface BoatScreenshotResult {
    readonly bytes: Buffer;
    readonly mediaType: BoatCuaImageMediaType;
    readonly width: number;
    readonly height: number;
    readonly activeWindow: string;
    /** Present when captured through `cua-driver`, allowing exact coordinate grounding. */
    readonly captureId?: string;
}
export interface BoatActionOptions {
    readonly display?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}
export interface BoatClickInput {
    readonly x: number;
    readonly y: number;
    readonly button?: BoatMouseButton;
    readonly clicks?: number;
}
export interface BoatMoveInput {
    readonly x: number;
    readonly y: number;
}
export interface BoatDragInput {
    readonly x: number;
    readonly y: number;
    readonly toX: number;
    readonly toY: number;
    readonly button?: BoatMouseButton;
}
export interface BoatTypeInput {
    readonly text: string;
}
export interface BoatKeyInput {
    readonly key: string;
}
export interface BoatScrollInput {
    readonly x: number;
    readonly y: number;
    readonly direction: BoatScrollDirection;
    readonly amount?: number;
}
export interface BoatOpenUrlInput {
    readonly url: string;
}
export interface BoatFocusWindowInput {
    readonly windowId: number;
    readonly pid?: number;
}
export interface BoatComputerController {
    screenshot(options?: BoatScreenshotOptions): Promise<BoatScreenshotResult>;
    getScreenSize(options?: BoatActionOptions): Promise<BoatScreenSize>;
    click(input: BoatClickInput, options?: BoatActionOptions): Promise<void>;
    move(input: BoatMoveInput, options?: BoatActionOptions): Promise<void>;
    drag(input: BoatDragInput, options?: BoatActionOptions): Promise<void>;
    type(input: BoatTypeInput, options?: BoatActionOptions): Promise<void>;
    key(input: BoatKeyInput, options?: BoatActionOptions): Promise<void>;
    scroll(input: BoatScrollInput, options?: BoatActionOptions): Promise<void>;
    openUrl(input: BoatOpenUrlInput, options?: BoatActionOptions): Promise<void>;
    listWindows(options?: BoatActionOptions): Promise<BoatDesktopWindow[]>;
    focusWindow(input: BoatFocusWindowInput, options?: BoatActionOptions): Promise<void>;
    readClipboard(options?: BoatActionOptions): Promise<string>;
    writeClipboard(input: BoatTypeInput, options?: BoatActionOptions): Promise<void>;
}
export declare const shellSingleQuote: typeof shellQuote;
/** Normalizes an X11 or portable key name to `cua-driver`'s key vocabulary. */
export declare function normalizeCuaKeyName(raw: string): string;
export declare function buildScreenSizeCommand(display?: string): string;
export declare function buildClickCommand(input: BoatClickInput, display?: string): string;
export declare function buildMoveCommand(input: BoatMoveInput, display?: string): string;
export declare function buildDragCommand(input: BoatDragInput, display?: string): string;
/**
 * Types arbitrary Unicode text via base64 -> clipboard (`xclip`) -> Ctrl+V,
 * falling back to `xdotool type --file -` when `xclip` is unavailable.
 */
export declare function buildTypeCommand(input: BoatTypeInput, display?: string): string;
export declare function buildKeyCommand(input: BoatKeyInput, display?: string): string;
export declare function buildScrollCommand(input: BoatScrollInput, display?: string): string;
export declare function buildOpenUrlCommand(input: BoatOpenUrlInput, display?: string): string;
export declare function buildListWindowsCommand(display?: string): string;
export declare function buildFocusWindowCommand(input: BoatFocusWindowInput, display?: string): string;
export declare function buildReadClipboardCommand(display?: string): string;
export declare function buildWriteClipboardCommand(input: BoatTypeInput, display?: string): string;
/** Parses `xdotool getdisplaygeometry` output (`1280 720`). */
export declare function parseScreenGeometry(output: string): BoatScreenSize;
/** Parses `<windowId>\t<title>` lines from {@link buildListWindowsCommand}. */
export declare function parseWindowList(output: string): BoatDesktopWindow[];
/**
 * Creates a {@link BoatComputerController} bound to a specific Boat sandbox ID.
 * When `cua` is supplied and `backend` is `"auto"` (default) or `"cua-driver"`,
 * desktop actions execute through Boat's `cua-driver` daemon first.
 */
export declare function createBoatComputer(client: BoatClient, sandboxId: string, defaults?: {
    readonly display?: string;
    readonly backend?: BoatComputerBackend;
    readonly cua?: BoatCuaDriver;
}): BoatComputerController;
export {};
