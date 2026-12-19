// Copied from vercel/eve@5f2d01710af1, packages/eve-code/extension/lib/command-failure.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
const MAX_STREAM_CHARS = 8_000;
function boundedStream(name, output) {
    const trimmed = output.trim();
    if (!trimmed)
        return undefined;
    if (trimmed.length <= MAX_STREAM_CHARS)
        return `${name}:\n${trimmed}`;
    return `${name} (last ${MAX_STREAM_CHARS} characters):\n${trimmed.slice(-MAX_STREAM_CHARS)}`;
}
export function commandFailureDetail(result) {
    const streams = [boundedStream("stdout", result.stdout), boundedStream("stderr", result.stderr)];
    return (streams.filter((stream) => stream !== undefined).join("\n") ||
        "no command output");
}
