// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/tools/provided/file-path-alias.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function prepareFilePathAlias(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (
    (Object.hasOwn(record, "filePath") && record.filePath !== undefined) ||
    typeof record.path !== "string"
  ) {
    return input;
  }
  const { path, ...rest } = record;
  return { ...rest, filePath: path };
}
