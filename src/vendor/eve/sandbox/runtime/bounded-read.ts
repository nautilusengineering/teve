// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bounded-read.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SandboxSession } from "../../shared/sandbox-session.js";
import { streamToBuffer } from "./stream-utils.js";

export interface BoundedRead {
  readonly bytes: Buffer;
  readonly overflowed: boolean;
}

export async function readSandboxFileBounded(
  sandbox: Pick<SandboxSession, "readFile">,
  path: string,
  maxBytes: number,
): Promise<BoundedRead | null> {
  const stream = await sandbox.readFile({ path });
  if (stream === null) return null;
  let overflowed = false;
  const bytes = await streamToBuffer(stream, {
    maxBytes,
    onOverflow: () => {
      overflowed = true;
    },
  });
  return { bytes, overflowed };
}
