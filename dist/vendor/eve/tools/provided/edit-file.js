import { defineTool, toolOutput } from "../../../../sandbox/shims/tools.js";
import { defineJsonSchema } from "../../../../sandbox/shims/tools.js";
import { frameworkTool } from "../../../../sandbox/shims/tools.js";
import { prepareJsonSchema } from "../../../../sandbox/shims/tools.js";
const EDIT_FILE_INPUT_SCHEMA = prepareJsonSchema({
    type: "object",
    properties: {
        path: { type: "string", description: "Path to the file to edit (relative or absolute)." },
        edits: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    oldText: {
                        type: "string",
                        description: "Exact text to replace. It must be unique in the original file and must not overlap any other edits[].oldText.",
                    },
                    newText: { type: "string", description: "Replacement text." },
                },
                required: ["oldText", "newText"],
            },
            description: "One or more targeted replacements, each matched against the original file, not incrementally.",
        },
    },
    required: ["path", "edits"],
}, prepareEditArguments);
const EDIT_FILE_OUTPUT_SCHEMA = defineJsonSchema({
    type: "object",
    properties: {
        path: { type: "string" },
        replacements: { type: "integer" },
    },
    required: ["path", "replacements"],
    additionalProperties: false,
});
/**
 * Framework-owned executor that edits files in the default sandbox.
 */
export const editFile = frameworkTool(defineTool({
    label: {
        start: (input) => typeof input.path === "string" ? `Edit ${input.path}` : "Edit",
    },
    description: "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. Make all changes to one file in a single call, and merge changes to the same block or nearby lines into one edit. Do not include large unchanged regions just to connect distant changes.",
    inputSchema: EDIT_FILE_INPUT_SCHEMA,
    outputSchema: EDIT_FILE_OUTPUT_SCHEMA,
    async execute(input, ctx) {
        const { path, edits } = input;
        if (!Array.isArray(edits) || edits.length === 0) {
            throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
        }
        const sandbox = await ctx.getSandbox();
        const absolutePath = await resolveEditPath(sandbox, path);
        const throwIfAborted = () => {
            if (ctx.abortSignal.aborted)
                throw new Error("Operation aborted");
        };
        return await withFileMutationQueue(`${ctx.session.id}\0${absolutePath}`, async () => {
            throwIfAborted();
            const [buffer, mode] = await Promise.all([
                readEditableFile(sandbox, absolutePath, path),
                readFileMode(sandbox, absolutePath),
            ]);
            throwIfAborted();
            if (buffer === null) {
                throw new Error(`Could not edit file: ${path}. Error code: ENOENT.`);
            }
            const { bom, text: content } = splitBom(decodeUtf8(buffer, path));
            const originalEnding = detectLineEnding(content);
            const newContent = applyEditsToNormalizedContent(normalizeToLF(content), edits, path);
            throwIfAborted();
            const written = restoreLineEndings(newContent, originalEnding);
            await sandbox.writeTextFile({ path: absolutePath, content: bom + written });
            if (mode !== undefined && mode !== DEFAULT_FILE_MODE) {
                await restoreFileMode(sandbox, absolutePath, mode);
            }
            return { path, replacements: edits.length };
        });
    },
    toModelOutput: (output) => toolOutput.text(`Successfully replaced ${output.replacements} block(s) in ${output.path}.`),
}));
export default editFile;
const DEFAULT_FILE_MODE = "644";
const EDIT_FILE_MAX_BYTES = 20 * 1024 * 1024;
async function readEditableFile(sandbox, absolutePath, path) {
    const stream = await sandbox.readFile({ path: absolutePath });
    if (stream === null)
        return null;
    const chunks = [];
    let total = 0;
    const reader = stream.getReader();
    try {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
            total += next.value.byteLength;
            if (total > EDIT_FILE_MAX_BYTES) {
                await reader.cancel().catch(() => { });
                throw new Error(`Could not edit file: ${path}. It is larger than ${EDIT_FILE_MAX_BYTES / (1024 * 1024)} MiB; ` +
                    "edit it in the sandbox instead, for example with `sed -i`.");
            }
            chunks.push(next.value);
        }
    }
    finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
}
async function readFileMode(sandbox, path) {
    try {
        const quoted = quoteShell(path);
        const result = await sandbox.run({
            command: `stat -L -c %a -- ${quoted} 2>/dev/null || stat -L -f %Lp -- ${quoted} 2>/dev/null`,
        });
        const mode = result.stdout.trim();
        return result.exitCode === 0 && /^[0-7]{3,4}$/u.test(mode) ? mode : undefined;
    }
    catch {
        return undefined;
    }
}
async function restoreFileMode(sandbox, path, mode) {
    try {
        await sandbox.run({ command: `chmod ${mode} -- ${quoteShell(path)}` });
    }
    catch { }
}
function quoteShell(value) {
    return `'${value.replaceAll("'", "'\\''")}'`;
}
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function decodeUtf8(buffer, path) {
    try {
        return UTF8.decode(buffer);
    }
    catch {
        throw new Error(`Could not edit file: ${path}. It is not valid UTF-8 text.`);
    }
}
function prepareEditArguments(input) {
    if (!isRecord(input))
        return input;
    const args = { ...input };
    if (typeof args.path !== "string" && typeof args.filePath === "string") {
        args.path = args.filePath;
        delete args.filePath;
    }
    if (typeof args.edits === "string") {
        try {
            const parsed = JSON.parse(args.edits);
            if (Array.isArray(parsed))
                args.edits = parsed;
            else if (isSingleEdit(parsed))
                args.edits = [parsed];
        }
        catch { }
    }
    else if (isSingleEdit(args.edits)) {
        args.edits = [args.edits];
    }
    if (typeof args.oldText !== "string" || typeof args.newText !== "string")
        return args;
    const { oldText, newText, ...rest } = args;
    const edits = Array.isArray(rest.edits) ? [...rest.edits] : [];
    edits.push({ oldText, newText });
    return { ...rest, edits };
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isSingleEdit(value) {
    return isRecord(value) && typeof value.oldText === "string" && typeof value.newText === "string";
}
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const HOME_PREFIX = /^(?:~|\$HOME)(?=\/|$)/u;
const editSandboxHomeCache = new WeakMap();
async function resolveEditHome(sandbox) {
    const cached = editSandboxHomeCache.get(sandbox);
    if (cached !== undefined)
        return await cached;
    const next = probeEditHome(sandbox).then((dir) => {
        if (dir === "")
            editSandboxHomeCache.delete(sandbox);
        return dir;
    });
    editSandboxHomeCache.set(sandbox, next);
    return await next;
}
async function probeEditHome(sandbox) {
    try {
        const probe = await sandbox.run({ command: `printf '%s' "$HOME"` });
        if (probe.exitCode !== 0)
            return "";
        const dir = probe.stdout.trim();
        if (dir.length === 0 ||
            !dir.startsWith("/") ||
            dir.includes("\0") ||
            dir.includes("\n") ||
            dir.includes("\r")) {
            return "";
        }
        return dir === "/" ? dir : dir.replace(/\/+$/, "");
    }
    catch {
        return "";
    }
}
async function resolveEditPath(sandbox, path) {
    let normalized = path.replace(UNICODE_SPACES, " ");
    if (normalized.startsWith("@"))
        normalized = normalized.slice(1);
    const home = HOME_PREFIX.exec(normalized)?.[0];
    if (home !== undefined) {
        const dir = await resolveEditHome(sandbox);
        if (dir === "")
            throw new Error(`Could not edit file: ${path}. The sandbox has no $HOME.`);
        normalized = `${dir === "/" ? "" : dir}${normalized.slice(home.length)}` || "/";
    }
    else if (normalized.startsWith("file://")) {
        normalized = decodeURIComponent(new URL(normalized).pathname);
    }
    return sandbox.resolvePath(normalized);
}
const fileMutationQueues = new Map();
async function withFileMutationQueue(key, run) {
    const previous = fileMutationQueues.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
        release = resolve;
    });
    const queued = previous.then(() => current);
    fileMutationQueues.set(key, queued);
    await previous;
    try {
        return await run();
    }
    finally {
        release();
        if (fileMutationQueues.get(key) === queued)
            fileMutationQueues.delete(key);
    }
}
function splitBom(content) {
    return content.startsWith("\uFEFF")
        ? { bom: "\uFEFF", text: content.slice(1) }
        : { bom: "", text: content };
}
function detectLineEnding(content) {
    const crlfIdx = content.indexOf("\r\n");
    const lfIdx = content.indexOf("\n");
    if (lfIdx === -1)
        return "\n";
    if (crlfIdx === -1)
        return "\n";
    return crlfIdx < lfIdx ? "\r\n" : "\n";
}
function normalizeToLF(text) {
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}
function restoreLineEndings(text, ending) {
    return ending === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}
function normalizeForFuzzyMatch(text) {
    return text
        .normalize("NFKC")
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
        .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
        .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
        .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
        .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}
function splitLinesWithEndings(content) {
    return content.match(/[^\n]*\n|[^\n]+/g) ?? [];
}
function getLineSpans(content) {
    let offset = 0;
    return splitLinesWithEndings(content).map((line) => {
        const span = { start: offset, end: offset + line.length };
        offset = span.end;
        return span;
    });
}
function getReplacementLineRange(lines, replacement) {
    const replacementStart = replacement.matchIndex;
    const replacementEnd = replacement.matchIndex + replacement.matchLength;
    const startLine = lines.findIndex((line) => replacementStart >= line.start && replacementStart < line.end);
    if (startLine === -1) {
        throw new Error("Replacement range is outside the base content.");
    }
    let endLine = startLine;
    while (endLine < lines.length && lines[endLine].end < replacementEnd) {
        endLine++;
    }
    if (endLine >= lines.length) {
        throw new Error("Replacement range is outside the base content.");
    }
    return { startLine, endLine: endLine + 1 };
}
function applyReplacements(content, replacements, offset = 0) {
    let result = content;
    for (let i = replacements.length - 1; i >= 0; i--) {
        const replacement = replacements[i];
        const matchIndex = replacement.matchIndex - offset;
        result =
            result.substring(0, matchIndex) +
                replacement.newText +
                result.substring(matchIndex + replacement.matchLength);
    }
    return result;
}
function applyReplacementsPreservingUnchangedLines(originalContent, baseContent, replacements) {
    const originalLines = splitLinesWithEndings(originalContent);
    const baseLines = getLineSpans(baseContent);
    if (originalLines.length !== baseLines.length) {
        throw new Error("Cannot preserve unchanged lines because the base content has a different line count.");
    }
    const groups = [];
    const sortedReplacements = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex);
    for (const replacement of sortedReplacements) {
        const range = getReplacementLineRange(baseLines, replacement);
        const current = groups.at(-1);
        if (current && range.startLine < current.endLine) {
            current.endLine = Math.max(current.endLine, range.endLine);
            current.replacements.push(replacement);
            continue;
        }
        groups.push({ ...range, replacements: [replacement] });
    }
    let originalLineIndex = 0;
    let result = "";
    for (const group of groups) {
        result += originalLines.slice(originalLineIndex, group.startLine).join("");
        const groupStartOffset = baseLines[group.startLine].start;
        const groupEndOffset = baseLines[group.endLine - 1].end;
        result += applyReplacements(baseContent.slice(groupStartOffset, groupEndOffset), group.replacements, groupStartOffset);
        originalLineIndex = group.endLine;
    }
    result += originalLines.slice(originalLineIndex).join("");
    return result;
}
function fuzzyFindText(content, oldText) {
    const exactIndex = content.indexOf(oldText);
    if (exactIndex !== -1) {
        return { found: true, index: exactIndex, matchLength: oldText.length, usedFuzzyMatch: false };
    }
    const fuzzyOldText = normalizeForFuzzyMatch(oldText);
    const fuzzyIndex = normalizeForFuzzyMatch(content).indexOf(fuzzyOldText);
    if (fuzzyIndex === -1) {
        return { found: false, index: -1, matchLength: 0, usedFuzzyMatch: false };
    }
    return { found: true, index: fuzzyIndex, matchLength: fuzzyOldText.length, usedFuzzyMatch: true };
}
function countOccurrences(content, oldText, fuzzy) {
    if (!fuzzy)
        return content.split(oldText).length - 1;
    const fuzzyContent = normalizeForFuzzyMatch(content);
    const fuzzyOldText = normalizeForFuzzyMatch(oldText);
    return fuzzyContent.split(fuzzyOldText).length - 1;
}
function getNotFoundError(path, editIndex, totalEdits) {
    if (totalEdits === 1) {
        return new Error(`Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`);
    }
    return new Error(`Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines.`);
}
function getDuplicateError(path, editIndex, totalEdits, occurrences) {
    if (totalEdits === 1) {
        return new Error(`Found ${occurrences} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`);
    }
    return new Error(`Found ${occurrences} occurrences of edits[${editIndex}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`);
}
function getEmptyOldTextError(path, editIndex, totalEdits) {
    if (totalEdits === 1) {
        return new Error(`oldText must not be empty in ${path}.`);
    }
    return new Error(`edits[${editIndex}].oldText must not be empty in ${path}.`);
}
function getNoChangeError(path, totalEdits) {
    if (totalEdits === 1) {
        return new Error(`No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`);
    }
    return new Error(`No changes made to ${path}. The replacements produced identical content.`);
}
function applyEditsToNormalizedContent(normalizedContent, edits, path) {
    const normalizedEdits = edits.map((edit) => ({
        oldText: normalizeToLF(edit.oldText),
        newText: normalizeToLF(edit.newText),
    }));
    for (let i = 0; i < normalizedEdits.length; i++) {
        if (normalizedEdits[i].oldText.length === 0) {
            throw getEmptyOldTextError(path, i, normalizedEdits.length);
        }
    }
    const usedFuzzyMatch = normalizedEdits.some((edit) => fuzzyFindText(normalizedContent, edit.oldText).usedFuzzyMatch);
    const replacementBaseContent = usedFuzzyMatch
        ? normalizeForFuzzyMatch(normalizedContent)
        : normalizedContent;
    const matchedEdits = [];
    for (let i = 0; i < normalizedEdits.length; i++) {
        const edit = normalizedEdits[i];
        const matchResult = fuzzyFindText(replacementBaseContent, edit.oldText);
        if (!matchResult.found) {
            throw getNotFoundError(path, i, normalizedEdits.length);
        }
        const occurrences = countOccurrences(replacementBaseContent, edit.oldText, matchResult.usedFuzzyMatch);
        if (occurrences > 1) {
            throw getDuplicateError(path, i, normalizedEdits.length, occurrences);
        }
        matchedEdits.push({
            editIndex: i,
            matchIndex: matchResult.index,
            matchLength: matchResult.matchLength,
            newText: edit.newText,
        });
    }
    matchedEdits.sort((a, b) => a.matchIndex - b.matchIndex);
    for (let i = 1; i < matchedEdits.length; i++) {
        const previous = matchedEdits[i - 1];
        const current = matchedEdits[i];
        if (previous.matchIndex + previous.matchLength > current.matchIndex) {
            throw new Error(`edits[${previous.editIndex}] and edits[${current.editIndex}] overlap in ${path}. Merge them into one edit or target disjoint regions.`);
        }
    }
    const newContent = usedFuzzyMatch
        ? applyReplacementsPreservingUnchangedLines(normalizedContent, replacementBaseContent, matchedEdits)
        : applyReplacements(replacementBaseContent, matchedEdits);
    if (normalizedContent === newContent) {
        throw getNoChangeError(path, normalizedEdits.length);
    }
    return newContent;
}
