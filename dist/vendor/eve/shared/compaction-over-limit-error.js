// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/compaction-over-limit-error.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export class CompactionOverLimitError extends Error {
    name = "CompactionOverLimitError";
}
export class CompactionResultOverLimitError extends CompactionOverLimitError {
    name = "CompactionResultOverLimitError";
}
