// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/ripgrep-probe.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SandboxSession } from "../../public/definitions/sandbox.js";

const RIPGREP_PROBE_COMMAND =
  "command -v rg >/dev/null 2>&1 || exit 127; " +
  "rg --line-number --color=never --hidden --glob '!.git/*' --max-count 1 -- " +
  "'__eve_ripgrep_probe_never_matches__' /dev/null";

export async function ripgrepIsAvailable(session: SandboxSession): Promise<boolean> {
  try {
    const result = await session.run({ command: RIPGREP_PROBE_COMMAND });
    return (result.exitCode === 0 || result.exitCode === 1) && result.stderr.trim().length === 0;
  } catch {
    return false;
  }
}
