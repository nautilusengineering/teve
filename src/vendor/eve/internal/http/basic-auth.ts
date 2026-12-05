// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/http/basic-auth.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function encodeBasicCredentials(username: string, password: string): string {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(`${username}:${password}`);
  const binaryString = Array.from(bytes, (byte) => String.fromCodePoint(byte)).join("");
  return btoa(binaryString);
}
