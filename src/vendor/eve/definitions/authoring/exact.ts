// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/definitions/authoring/exact.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/**
 * Keeps definition helpers from accepting authored keys outside the public
 * definition shape while preserving literal inference for valid inputs.
 */
export type ExactDefinition<TInput, TShape> = TInput & {
  readonly [TKey in Exclude<keyof TInput, keyof TShape>]: never;
};
