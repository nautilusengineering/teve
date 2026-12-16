// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/compaction-over-limit-error.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export class CompactionOverLimitError extends Error {
  override readonly name: string = "CompactionOverLimitError";
}

export class CompactionResultOverLimitError extends CompactionOverLimitError {
  override readonly name = "CompactionResultOverLimitError";
}
