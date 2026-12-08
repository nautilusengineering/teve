// Copied from vercel/eve@3efb0aaeb27e, packages/eve/src/public/hooks/index.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  type HookContext,
  type HookDefinition,
  type HookEvent,
  type HookEventKey,
  type HookEventMap,
  type HookEventType,
  type HookContinueEventKey,
  type HookContinueOptions,
  type HookContinueResult,
  type StreamEventHook,
  type StreamEventHooks,
  defineHook,
} from "../definitions/hook.js";
export type {
  DynamicKey,
  DynamicTurn,
  Memo,
  Occurrence,
  SessionFrame,
} from "../../../../hooks/shims/dynamic.js";
