// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/truncate-output.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const MAX_OUTPUT_LINES = 2000;
export const MAX_OUTPUT_BYTES = 50 * 1024;
export const MAX_LINE_LENGTH = 2000;
const LINE_TRUNCATION_SUFFIX = " [truncated]";
export function truncateHead(text) {
    return truncateByDirection(text, "head");
}
export function truncateTail(text) {
    return truncateByDirection(text, "tail");
}
function truncateByDirection(text, direction) {
    const rawLines = text.split("\n");
    const totalLines = countLogicalLines(rawLines);
    const fromStart = direction === "head";
    const kept = [];
    let bytes = 0;
    const start = fromStart ? 0 : rawLines.length - 1;
    const step = fromStart ? 1 : -1;
    for (let i = start; i >= 0 && i < rawLines.length && kept.length < MAX_OUTPUT_LINES; i += step) {
        const line = capLineLength(rawLines[i] ?? "");
        const lineBytes = Buffer.byteLength(line, "utf8") + 1;
        if (bytes + lineBytes > MAX_OUTPUT_BYTES && kept.length > 0) {
            break;
        }
        kept.push(line);
        bytes += lineBytes;
    }
    if (!fromStart) {
        kept.reverse();
    }
    return {
        output: kept.join("\n"),
        outputLines: kept.length,
        totalLines,
        truncated: kept.length < totalLines,
    };
}
export function capLineLength(line) {
    if (line.length <= MAX_LINE_LENGTH) {
        return line;
    }
    return line.slice(0, MAX_LINE_LENGTH) + LINE_TRUNCATION_SUFFIX;
}
function countLogicalLines(lines) {
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        return lines.length - 1;
    }
    return lines.length;
}
