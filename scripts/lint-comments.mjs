#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { parseSync } from "oxc-parser";

const ROOT = path.resolve(import.meta.dirname, "..");

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const JS_FILE = /\.[cm]?jsx?$/;

export const STRICT = ["ui/"];

export const DEFERRED = [];

export const IGNORED = [
  /(^|\/)dist\//,
  /(^|\/)generated\//,
  /\.generated\.[cm]?[jt]sx?$/,
  /^src\/vendor\//,
];

const DIRECTIVE =
  /^(?:biome-ignore|@ts-(?:expect-error|ignore|nocheck|check)\b|@deprecated\b|eslint[- ]|oxlint-|prettier-ignore|(?:istanbul|c8|v8) ignore|@vite-ignore|(?:webpack|turbopack)[A-Z]|[@#]__(?:PURE|NO_SIDE_EFFECTS)__|@jsx|@(?:vitest|jest)-environment|@license|@preserve|[#@] ?source(?:Mapping)?URL=)/;
const PRAGMA_LINE = /^(?:@ts-(?:expect-error|ignore|nocheck)\b|@(?:vitest|jest)-environment\b)/;
const TRIPLE_SLASH = /^\/\/\/\s*<(?:reference|amd-)/;
const JS_TYPE_TAG =
  /@(?:(?:type|typedef|param|arg|argument|returns?|satisfies|import|callback|property|prop|this|enum|implements|extends|augments)\s*\{|template\s|overload\b)/;

const STRICT_MESSAGE =
  "Comments are banned here. Delete it. Record non-obvious decisions in docs/ and enforce invariants in code or tests.";
const NEW_MESSAGE =
  "This file holds no comments on the base branch, so it may hold none. Delete it. Record non-obvious decisions in docs/ and enforce invariants in code or tests.";

function isStrict(file, strict = STRICT, deferred = DEFERRED) {
  return strict.some((prefix) => file.startsWith(prefix)) && !deferred.includes(file);
}

function isIgnored(file) {
  return IGNORED.some((pattern) => pattern.test(file));
}

function commentLines(raw) {
  const body = raw.startsWith("//")
    ? raw.slice(2)
    : raw.startsWith("/*!")
      ? raw.slice(3, -2)
      : raw.slice(2, -2);
  return body.split("\n").map((line) => line.replace(/^[\s*/]+/, "").trimEnd());
}

function isDirective(raw, file) {
  if (TRIPLE_SLASH.test(raw)) return true;
  const lines = commentLines(raw);
  if (DIRECTIVE.test(lines.find((line) => line !== "") ?? "")) return true;
  if (lines.some((line) => PRAGMA_LINE.test(line))) return true;
  return JS_FILE.test(file) && raw.startsWith("/**") && JS_TYPE_TAG.test(raw);
}

function parse(file, text) {
  return parseSync(file, text);
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function positionOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low, character: offset - starts[low] };
}

function collectEmptyJsxExpressions(root) {
  const found = [];
  const stack = [[root, null]];
  while (stack.length > 0) {
    const [node, parent] = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push([item, parent]);
      continue;
    }
    if (
      node.type === "JSXExpressionContainer" &&
      node.expression?.type === "JSXEmptyExpression" &&
      (parent?.type === "JSXElement" || parent?.type === "JSXFragment")
    ) {
      found.push({ pos: node.start, end: node.end });
    }
    for (const key of Object.keys(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      const value = node[key];
      if (value && typeof value === "object") stack.push([value, node]);
    }
  }
  return found;
}

function extractRanges(parsed) {
  const hashbangEnd = parsed.program.hashbang?.end ?? 0;
  return parsed.comments
    .filter((comment) => comment.start >= hashbangEnd)
    .map((comment) => ({ pos: comment.start, end: comment.end }))
    .sort((a, b) => a.pos - b.pos);
}

function commentRanges(parsed) {
  const ranges = extractRanges(parsed);
  const emptyJsxExpressions = collectEmptyJsxExpressions(parsed.program);
  return { ranges, emptyJsxExpressions };
}

export function findComments(file, text) {
  if (!text.includes("//") && !text.includes("/*")) return [];
  const parsed = parse(file, text);
  const ranges = extractRanges(parsed);
  if (ranges.length === 0) return [];
  const starts = lineStarts(text);
  const comments = [];
  for (const range of ranges) {
    const raw = text.slice(range.pos, range.end);
    if (isDirective(raw, file)) continue;
    const start = positionOf(starts, range.pos);
    const endLine = positionOf(starts, range.end).line + 1;
    const last = comments.at(-1);
    const continues =
      last?.text.startsWith("//") &&
      raw.startsWith("//") &&
      start.line === last.endLine &&
      start.character + 1 === last.column;
    if (continues) {
      last.endLine = endLine;
      last.text += `\n${raw}`;
    } else {
      comments.push({ line: start.line + 1, column: start.character + 1, endLine, text: raw });
    }
  }
  return comments;
}

function loaderFor(file) {
  if (/\.tsx$/.test(file)) return "tsx";
  if (/\.[cm]?ts$/.test(file)) return "ts";
  if (/\.jsx$/.test(file)) return "jsx";
  return "js";
}

function astFingerprint(file, text) {
  const result = parse(file, text);
  if (result.errors.length > 0) return null;
  return JSON.stringify(result.program, (key, value) => {
    if (key === "start" || key === "end") return undefined;
    if (typeof value === "bigint") return `${value}n`;
    if (value instanceof RegExp) return value.toString();
    return value;
  });
}

function emitted(file, text) {
  try {
    const result = transformSync(text, {
      loader: loaderFor(file),
      jsx: "automatic",
      legalComments: "none",
    });
    return `${result.warnings.length}\n${result.code}`;
  } catch {
    return null;
  }
}

function isSameCode(file, before, after, hasHolder) {
  if (hasHolder) {
    const beforeOut = emitted(file, before);
    if (beforeOut === null || beforeOut !== emitted(file, after)) return false;
    return parse(file, after).errors.length === 0;
  }
  const beforeAst = astFingerprint(file, before);
  return beforeAst !== null && beforeAst === astFingerprint(file, after);
}

function isBlank(line) {
  return line !== undefined && line.trim() === "";
}

export function stripComments(file, text) {
  if (!text.includes("//") && !text.includes("/*")) return { text, removed: 0 };
  const parsed = parse(file, text);
  const { ranges, emptyJsxExpressions } = commentRanges(parsed);
  const directives = ranges.filter((range) => isDirective(text.slice(range.pos, range.end), file));
  const directiveSet = new Set(directives);
  const targets = ranges.filter((range) => !directiveSet.has(range));
  if (targets.length === 0) return { text, removed: 0 };

  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lineStart = (pos) => text.lastIndexOf("\n", pos - 1) + 1;
  const nextLine = (pos) => {
    const feed = text.indexOf("\n", pos);
    return feed === -1 ? text.length : feed + 1;
  };
  const lineEnd = (pos) => {
    const feed = text.indexOf("\n", pos);
    const end = feed === -1 ? text.length : feed;
    return end > pos && text[end - 1] === "\r" ? end - 1 : end;
  };

  const cuts = [];
  for (const target of targets) {
    const raw = text.slice(target.pos, target.end);
    const deprecated =
      raw.startsWith("/**") && commentLines(raw).find((line) => line.startsWith("@deprecated"));
    if (deprecated) {
      cuts.push({ start: target.pos, end: target.end, insert: `/** ${deprecated} */` });
      continue;
    }
    const holder = emptyJsxExpressions.find(
      (node) =>
        node.pos <= target.pos &&
        target.end <= node.end &&
        !directives.some((directive) => node.pos <= directive.pos && directive.end <= node.end)
    );
    const range = holder ?? target;
    const before = text.slice(lineStart(range.pos), range.pos);
    const after = text.slice(range.end, lineEnd(range.end));
    const lead = before.length - before.trimEnd().length;
    const gap = after.length - after.trimStart().length;
    if (before.trim() === "" && after.trim() === "") {
      cuts.push({ start: lineStart(range.pos), end: nextLine(range.end), line: true, holder });
    } else if (after.trim() === "") {
      cuts.push({ start: range.pos - lead, end: lineEnd(range.end), holder });
    } else if (holder) {
      cuts.push({ start: range.pos, end: range.end, holder: true });
    } else if (before.trim() === "") {
      cuts.push({ start: range.pos, end: range.end + gap });
    } else if (raw.includes("\n")) {
      const indent = before.match(/^[ \t]*/)[0];
      cuts.push({ start: range.pos - lead, end: range.end + gap, insert: `${newline}${indent}` });
    } else if (gap > 0 && (lead > 0 || "([{<".includes(text[range.pos - 1]))) {
      cuts.push({ start: range.pos, end: range.end + gap });
    } else if (lead > 0 && ",;)]}>".includes(after[0])) {
      cuts.push({ start: range.pos - lead, end: range.end });
    } else if (lead === 0 && gap === 0 && /[\w$]/.test(text[range.pos - 1]) && /[\w$]/.test(after[0])) {
      cuts.push({ start: range.pos, end: range.end, insert: " " });
    } else {
      cuts.push({ start: range.pos, end: range.end });
    }
  }

  cuts.sort((a, b) => a.start - b.start);
  const pieces = [];
  const seams = [];
  const touched = [];
  let cursor = 0;
  let keptLines = 0;
  for (const cut of cuts) {
    if (cut.start < cursor) {
      cursor = Math.max(cursor, cut.end);
      continue;
    }
    const piece = text.slice(cursor, cut.start);
    pieces.push(piece);
    keptLines += piece.split("\n").length - 1;
    (cut.line ? seams : touched).push(keptLines);
    if (cut.insert) {
      pieces.push(cut.insert);
      keptLines += cut.insert.split("\n").length - 1;
    }
    cursor = cut.end;
  }
  pieces.push(text.slice(cursor));

  const lines = pieces.join("").split("\n");
  for (const index of touched) lines[index] = lines[index].replace(/[ \t]+(\r?)$/, "$1");
  const dropped = new Set();
  const previousKept = (index) => {
    let at = index - 1;
    while (dropped.has(at)) at -= 1;
    return at;
  };
  for (const seam of seams) {
    const before = previousKept(seam);
    const opens = before < 0 || isBlank(lines[before]) || /[{[(]$/.test(lines[before].trimEnd());
    let next = seam;
    while (opens && next < lines.length - 1 && isBlank(lines[next])) {
      dropped.add(next);
      next += 1;
    }
    const closes = next >= lines.length - 1 || /^[}\])]/.test(lines[next].trimStart());
    if (closes && before >= 0 && isBlank(lines[before])) dropped.add(before);
  }
  const stripped = lines.filter((_, index) => !dropped.has(index)).join("\n");

  if (!isSameCode(file, text, stripped, cuts.some((cut) => cut.holder))) {
    return { text, removed: 0, unsafe: true };
  }
  return {
    text: stripped,
    removed: findComments(file, text).length - findComments(file, stripped).length,
  };
}

export function violations(counts, baseCounts, options = {}) {
  const strictPaths = options.strict ?? STRICT;
  const deferredFiles = options.deferred ?? DEFERRED;
  return Object.entries(counts).flatMap(([file, count]) => {
    const strict = isStrict(file, strictPaths, deferredFiles);
    const allowed = strict ? 0 : (baseCounts[file] ?? 0);
    return count > allowed ? [{ file, count, allowed, strict }] : [];
  });
}

function git(...args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function isSource(file) {
  return SOURCE_FILE.test(file) && !isIgnored(file);
}

export function matchesPrefix(file, prefix) {
  return prefix === "" || file === prefix || file.startsWith(prefix.replace(/\/?$/, "/"));
}

function trackedSources(prefixes) {
  return git("ls-files")
    .split("\n")
    .filter(
      (file) =>
        isSource(file) &&
        (prefixes.length === 0 || prefixes.some((prefix) => matchesPrefix(file, prefix))) &&
        existsSync(path.join(ROOT, file))
    );
}

function fromRoot(arg) {
  return path.relative(ROOT, path.resolve(arg)).split(path.sep).join("/");
}

function read(file) {
  return readFileSync(path.join(ROOT, file), "utf8");
}

function resolveBase(requested) {
  if (requested) return requested;
  try {
    return git("merge-base", "HEAD", "origin/main").trim();
  } catch {
    return "HEAD";
  }
}

function changedSince(base) {
  const changes = git("diff", "--name-status", "-M", "--diff-filter=AMR", base)
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .map(([, from, to]) => ({ file: to ?? from, from }));
  const added = git("ls-files", "--others", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .map((file) => ({ file }));
  return [...changes, ...added].filter(
    (change) => isSource(change.file) && existsSync(path.join(ROOT, change.file))
  );
}

function countAt(base, file) {
  try {
    return findComments(file, git("show", `${base}:${file}`)).length;
  } catch {
    return 0;
  }
}

function runCheck(args) {
  const baseFlag = args.indexOf("--base");
  if (baseFlag !== -1 && (!args[baseFlag + 1] || args[baseFlag + 1].startsWith("--"))) {
    console.error("Missing value for --base. Run with --help.");
    process.exit(2);
  }
  const base = resolveBase(baseFlag === -1 ? undefined : args[baseFlag + 1]);
  const paths = args.filter((_, index) => baseFlag === -1 || (index !== baseFlag && index !== baseFlag + 1));
  const unknown = paths.find((arg) => arg.startsWith("--"));
  if (unknown) {
    console.error(`Unknown option ${unknown}. Run with --help.`);
    process.exit(2);
  }
  const changes = changedSince(base);
  const from = new Map(changes.map((change) => [change.file, change.from]));
  const strictFiles = STRICT.length > 0 ? trackedSources(STRICT) : [];
  const files =
    paths.length === 0
      ? [...new Set([...changes.map((change) => change.file), ...strictFiles])]
      : [
          ...new Set(
            paths.map(fromRoot).flatMap((file) => {
              const target = path.join(ROOT, file);
              if (file.startsWith("..") || !existsSync(target)) return [];
              if (statSync(target).isDirectory()) return trackedSources([file]);
              return isSource(file) ? [file] : [];
            })
          ),
        ];
  const found = Object.fromEntries(files.map((file) => [file, findComments(file, read(file))]));
  const counts = Object.fromEntries(files.map((file) => [file, found[file].length]));
  const baseCounts = Object.fromEntries(
    files
      .filter((file) => !isStrict(file) && counts[file] > 0)
      .map((file) => [file, from.has(file) ? (from.get(file) ? countAt(base, from.get(file)) : 0) : countAt(base, file)])
  );
  const failed = violations(counts, baseCounts);
  for (const failure of failed) {
    if (failure.allowed > 0) {
      const message = `${failure.count} comments, ${failure.allowed} on the base branch. This file may not gain comments. Delete the new ones.`;
      console.log(`${failure.file}  ${message}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error file=${failure.file}::${message}`);
      continue;
    }
    const message = failure.strict ? STRICT_MESSAGE : NEW_MESSAGE;
    for (const comment of found[failure.file]) {
      console.log(`${failure.file}:${comment.line}:${comment.column}  ${message}`);
      if (process.env.GITHUB_ACTIONS) {
        console.log(
          `::error file=${failure.file},line=${comment.line},col=${comment.column}::${message}`
        );
      }
    }
  }
  console.log(
    `Checked ${files.length} files against ${base.slice(0, 10)}: ${failed.length} with comment violations.`
  );
  process.exit(failed.length > 0 ? 1 : 0);
}

function runList(prefixes) {
  for (const file of trackedSources(prefixes.map(fromRoot))) {
    for (const comment of findComments(file, read(file))) {
      console.log(JSON.stringify({ file, ...comment }));
    }
  }
}

function runStrip(prefixes) {
  if (prefixes.length === 0) {
    console.error("Pass at least one path to strip.");
    process.exit(2);
  }
  const totals = { files: 0, comments: 0, lines: 0 };
  const unsafe = [];
  for (const file of trackedSources(prefixes.map(fromRoot))) {
    if (DEFERRED.includes(file)) continue;
    const before = read(file);
    const result = stripComments(file, before);
    if (result.unsafe) unsafe.push(file);
    if (result.text === before) continue;
    writeFileSync(path.join(ROOT, file), result.text);
    totals.files += 1;
    totals.comments += result.removed;
    totals.lines += before.split("\n").length - result.text.split("\n").length;
  }
  console.log(
    `Deleted ${totals.comments} comments from ${totals.files} files (${totals.lines} lines).`
  );
  for (const file of unsafe) {
    console.log(`${file}  Left alone: deleting its comments would change the code.`);
  }
  process.exit(unsafe.length > 0 ? 1 : 0);
}

function runStats(prefixes) {
  const areas = {};
  for (const file of trackedSources(prefixes.map(fromRoot))) {
    const before = read(file);
    const result = stripComments(file, before);
    const area = file.includes("/") ? file.split("/").slice(0, 2).join("/") : "(root)";
    areas[area] ??= { files: 0, filesWithComments: 0, lines: 0, comments: 0, shedLines: 0 };
    areas[area].files += 1;
    areas[area].lines += before.split("\n").length;
    if (result.removed === 0) continue;
    areas[area].filesWithComments += 1;
    areas[area].comments += result.removed;
    areas[area].shedLines += before.split("\n").length - result.text.split("\n").length;
  }
  const total = { files: 0, filesWithComments: 0, lines: 0, comments: 0, shedLines: 0 };
  for (const area of Object.values(areas)) {
    for (const key of Object.keys(total)) total[key] += area[key];
  }
  console.log(JSON.stringify({ total, areas }, null, 2));
}

const MODES = {
  "--list": runList,
  "--strip": runStrip,
  "--stats": runStats,
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "--help") {
    const strictSummary = STRICT.length > 0 ? `fail on a comment in ${STRICT.join(", ")}, and ` : "";
    console.log(`Usage: node scripts/lint-comments.mjs [--base <rev>] [path ...]
  (no flag)       ${strictSummary}fail on a changed file that holds more comments than it holds at <rev>
                  <rev> defaults to the merge base with origin/main
  --list <path>   print every comment under the paths as JSON lines
  --strip <path>  delete every comment under the paths
  --stats [path]  comment and line totals by area`);
  } else if (mode in MODES) {
    MODES[mode](rest);
  } else {
    runCheck(process.argv.slice(2));
  }
}
