// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/docker-base-setup.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { WORKSPACE_ROOT } from "../../../runtime/workspace/types.js";
export function buildDockerBaseSetupScript() {
    return [
        "set -e",
        `mkdir -p ${WORKSPACE_ROOT}`,
        'command -v bash >/dev/null 2>&1 || { echo "the sandbox image must provide bash" >&2; exit 70; }',
        "if [ ! /dev/fd -ef /proc/self/fd ]; then",
        '  [ ! -e /dev/fd ] || { echo "the sandbox runtime must expose open descriptors through /dev/fd" >&2; exit 70; }',
        '  [ -d /proc/self/fd ] || { echo "the sandbox runtime must provide /proc/self/fd" >&2; exit 70; }',
        "  ln -s /proc/self/fd /dev/fd 2>/dev/null || [ /dev/fd -ef /proc/self/fd ]",
        "fi",
        'test /dev/fd -ef /proc/self/fd || { echo "the sandbox runtime must expose open descriptors through /dev/fd" >&2; exit 70; }',
    ].join("\n");
}
