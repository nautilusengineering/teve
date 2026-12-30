// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-events/checker-hook.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { StoredLine } from "./envelope.js";
import type { SessionView } from "../session-projection/tables.js";

export type StreamLineChecker = (view: SessionView, line: StoredLine, position: number) => void;

let registeredChecker: StreamLineChecker | undefined;

export function registerStreamLineChecker(checker: StreamLineChecker): void {
  registeredChecker = checker;
}

export function checkStreamLineIfRegistered(
  view: SessionView,
  line: StoredLine,
  position: number,
): void {
  registeredChecker?.(view, line, position);
}
