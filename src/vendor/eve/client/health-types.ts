// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/health-types.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/** Ready response from the workflow health endpoint. */
export interface HealthResult {
  ok: true;
  status: "ready";
  workflowId: string;
}
