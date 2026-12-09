import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findComments,
  matchesPrefix,
  stripComments,
  violations,
} from "./lint-comments.mjs";

const texts = (file, source) => findComments(file, source).map((comment) => comment.text);

test("finds line, block, and doc comments with their positions", () => {
  const source = ["// one", "const a = 1; /* two */", "/** three */", "export const b = a;", ""].join(
    "\n"
  );
  assert.deepEqual(
    findComments("a.ts", source).map((comment) => [comment.line, comment.column, comment.text]),
    [
      [1, 1, "// one"],
      [2, 14, "/* two */"],
      [3, 1, "/** three */"],
    ]
  );
});

test("computes accurate UTF-16 offsets after multibyte characters", () => {
  const source = ['const emoji = "😀"; // trailing', "export const x = emoji;", ""].join("\n");
  assert.deepEqual(
    findComments("a.ts", source).map((comment) => [comment.line, comment.column, comment.text]),
    [[1, 21, "// trailing"]]
  );
});

test("ignores comment markers inside strings, templates, regexes, and JSX text", () => {
  const source = [
    'const url = "https://example.com/* not a comment */";',
    "const tpl = `${url}// still text ${1 + 1} /* text */`;",
    "const re = /https?:\\/\\//;",
    "export const el = <a href={url}>see http://example.com // text</a>;",
    "",
  ].join("\n");
  assert.deepEqual(texts("a.tsx", source), []);
});

test("finds comments inside JSX expressions and template substitutions", () => {
  const source = [
    "export const el = (",
    "  <div>",
    "    {/* jsx */}",
    "    {`${1 /* inner */}`}",
    "  </div>",
    ");",
    "",
  ].join("\n");
  assert.deepEqual(texts("a.tsx", source), ["/* jsx */", "/* inner */"]);
});

test("allows tool directives and shebangs in both TS and JS files", () => {
  const source = [
    "#!/usr/bin/env node",
    '/// <reference types="node" />',
    "// biome-ignore lint/suspicious/noExplicitAny: provider payload",
    "const a: any = 1;",
    "// @ts-expect-error wrong on purpose",
    "const b: string = a as number;",
    "/* v8 ignore next */",
    "export const c = /* @__PURE__ */ String(b);",
    "",
  ].join("\n");
  assert.deepEqual(texts("a.ts", source), []);
  const jsSource = [
    "#!/usr/bin/env node",
    'const url = "https://example.com";',
    "export const out = url;",
    "",
  ].join("\n");
  assert.deepEqual(texts("a.mjs", jsSource), []);
  assert.deepEqual(stripComments("a.mjs", `${jsSource}// note\n`), {
    text: jsSource,
    removed: 1,
  });
});

test("allows doc comments that carry types in JavaScript files only", () => {
  const source = ["/** @param {string} name */", "export function hi(name) {", "  return name;", "}", ""].join(
    "\n"
  );
  assert.deepEqual(texts("a.mjs", source), []);
  assert.deepEqual(texts("a.ts", source), ["/** @param {string} name */"]);
});

test("strips whole-line, trailing, and inline comments and keeps directives", () => {
  const source = [
    "// header",
    "",
    "import { x } from './x';",
    "",
    "// section",
    "",
    "/**",
    " * doc",
    " */",
    "export function f(a /* inline */, b) {",
    "  // first",
    "",
    "  // biome-ignore lint/suspicious/noConsole: wanted",
    "  console.log(a); // trailing",
    "",
    "  // last",
    "}",
    "",
  ].join("\n");
  const expected = [
    "import { x } from './x';",
    "",
    "export function f(a, b) {",
    "  // biome-ignore lint/suspicious/noConsole: wanted",
    "  console.log(a);",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(stripComments("a.ts", source), { text: expected, removed: 7 });
});

test("strips a JSX comment together with its braces", () => {
  const source = [
    "export const el = (",
    "  <div>",
    "    {/* note */}",
    "    <span />",
    "  </div>",
    ");",
    "",
  ].join("\n");
  const expected = ["export const el = (", "  <div>", "    <span />", "  </div>", ");", ""].join("\n");
  assert.deepEqual(stripComments("a.tsx", source), { text: expected, removed: 1 });
});

test("refuses to strip when the compiled output would change", () => {
  const source = [
    "export const el = (",
    "  <p>",
    "    Hello",
    "    {/* note */}",
    "    world",
    "  </p>",
    ");",
    "",
  ].join("\n");
  assert.deepEqual(stripComments("a.tsx", source), { text: source, removed: 0, unsafe: true });
});

test("fails any comment in a strict path and any growth past the base branch", () => {
  const counts = {
    "ui/src/App.tsx": 1,
    "src/grew.ts": 3,
    "src/same.ts": 2,
    "src/shrank.ts": 1,
    "src/new.ts": 1,
    "src/clean.ts": 0,
  };
  const baseline = {
    "ui/src/App.tsx": 5,
    "src/grew.ts": 2,
    "src/same.ts": 2,
    "src/shrank.ts": 4,
  };
  assert.deepEqual(
    violations(counts, baseline).map((violation) => violation.file),
    ["ui/src/App.tsx", "src/grew.ts", "src/new.ts"]
  );
});

test("holds a deferred file in a strict path to its count on the base branch", () => {
  const options = { strict: ["src/"], deferred: ["src/legacy.ts"] };
  assert.deepEqual(violations({ "src/legacy.ts": 5 }, { "src/legacy.ts": 5 }, options), []);
  assert.deepEqual(
    violations({ "src/legacy.ts": 6 }, { "src/legacy.ts": 5 }, options).map((violation) => violation.allowed),
    [5]
  );
});

test("counts a run of adjacent line comments as one comment", () => {
  const three = ["// one", "// two", "// three", "export const a = 1;", ""].join("\n");
  const four = ["// one", "// two", "// three", "// four", "export const a = 1;", ""].join("\n");
  const apart = ["// one", "", "// two", "export const a = 1;", ""].join("\n");
  assert.equal(findComments("a.ts", three).length, 1);
  assert.equal(findComments("a.ts", four).length, 1);
  assert.equal(findComments("a.ts", apart).length, 2);
});

test("allows a pragma on a later line of a comment and after three slashes", () => {
  const source = [
    "/* wrong on purpose",
    " @ts-expect-error */",
    "const a: string = 1;",
    "/// @ts-ignore",
    "export const b: string = a as never as number;",
    "",
  ].join("\n");
  assert.deepEqual(texts("a.ts", source), []);
});

test("allows pinned license and preserve directives while rejecting pinned prose", () => {
  assert.deepEqual(
    texts("a.ts", "/*! @license Apache-2.0 */\n/*!\n * @preserve\n */\nexport const a = 1;\n"),
    []
  );
  assert.deepEqual(texts("a.ts", "/*! just prose */\nexport const a = 1;\n"), [
    "/*! just prose */",
  ]);
});

test("matches repository root prefix and subdirectory prefixes cleanly", () => {
  assert.equal(matchesPrefix("src/client.ts", ""), true);
  assert.equal(matchesPrefix("src/client.ts", "src"), true);
  assert.equal(matchesPrefix("src/client.ts", "src/"), true);
  assert.equal(matchesPrefix("src/client.ts", "src/client.ts"), true);
  assert.equal(matchesPrefix("src-extra/client.ts", "src"), false);
});

test("keeps a deprecation tag when it strips a doc comment", () => {
  const source = [
    "/**",
    " * Old name.",
    " * @deprecated Use `b`.",
    " */",
    "export const a = 1;",
    "/** @deprecated Use `b`. */",
    "export const c = 1;",
    "",
  ].join("\n");
  const expected = [
    "/** @deprecated Use `b`. */",
    "export const a = 1;",
    "/** @deprecated Use `b`. */",
    "export const c = 1;",
    "",
  ].join("\n");
  assert.deepEqual(stripComments("a.ts", source), { text: expected, removed: 1 });
  assert.deepEqual(texts("a.ts", expected), []);
});

test("strips two comments that share a line", () => {
  assert.deepEqual(stripComments("a.ts", "foo(); /* a */ // b\nbar();\n"), {
    text: "foo();\nbar();\n",
    removed: 2,
  });
});

test("keeps the tokens on both sides of an inline comment apart", () => {
  assert.equal(
    stripComments("a.ts", "export type K<T> = keyof/* c */T;\n").text,
    "export type K<T> = keyof T;\n"
  );
  const source = ["export type A = { a: string /* x", "*/ b: number };", ""].join("\n");
  assert.equal(
    stripComments("a.ts", source).text,
    ["export type A = { a: string", "b: number };", ""].join("\n")
  );
});

test("strips comments in files containing bigint and regex literals", () => {
  const source = ["// note", "export const n = 1n;", "export const re = /foo/g;", ""].join("\n");
  assert.deepEqual(stripComments("a.ts", source), {
    text: ["export const n = 1n;", "export const re = /foo/g;", ""].join("\n"),
    removed: 1,
  });
});

test("keeps CRLF line endings", () => {
  assert.equal(
    stripComments("a.ts", "const a = 1; // one\r\n// two\r\nexport const b = a;\r\n").text,
    "const a = 1;\r\nexport const b = a;\r\n"
  );
});
