// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/context/model-call-scope.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { contextScopeValue, withContextScopeValue } from "../../../sandbox/shims/context.js";

const MODEL_CALL = Symbol.for("eve.modelCall");

export function withModelCall<T>(fn: () => T): T {
  return withContextScopeValue(MODEL_CALL, true, fn);
}

export function isInModelCallScope(): boolean {
  return contextScopeValue(MODEL_CALL) === true;
}
