// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/vercel-sdk-types.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type * as Vercel from "@vercel/sandbox";

export type VercelCreateOptions = NonNullable<Parameters<typeof Vercel.Sandbox.create>[0]>;

export type VercelGetOptions = Parameters<typeof Vercel.Sandbox.get>[0];

export type VercelModule = typeof Vercel;

export type VercelSandbox = Vercel.Sandbox;
