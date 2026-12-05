#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function fail(rule, message) {
  failures.push(`[${rule}] ${message}`);
}

function walkFiles(dir, predicate, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".tmp-")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function runtimeImportSpecifiers(source) {
  const cleaned = stripComments(source);
  const specifiers = [];
  const pattern = /(?:^|[;\n])\s*(import|export)\s+(?!type\b)([\s\S]*?from\s+)?["']([^"']+)["']/g;
  for (const match of cleaned.matchAll(pattern)) {
    const clause = match[2] ?? "";
    const specifier = match[3];
    const namedOnly = clause.match(/^\{\s*([\s\S]*?)\s*\}\s*from\s*$/);
    if (namedOnly) {
      const items = namedOnly[1].split(",").map((item) => item.trim()).filter(Boolean);
      if (items.length > 0 && items.every((item) => /^type\s+/.test(item))) continue;
    }
    specifiers.push(specifier);
  }
  return specifiers;
}

function resolveLocalTs(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier.replace(/\.js$/, ""));
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function checkWorkflowSandboxPurity() {
  const workflowEntries = [
    path.join(root, "src/workflow.ts"),
    ...walkFiles(path.join(root, "src"), (file) => file.endsWith("-workflow.ts")),
  ].filter((file) => existsSync(file));

  const visited = new Set();
  const queue = workflowEntries.map((file) => ({ file, trail: [path.relative(root, file)] }));
  while (queue.length > 0) {
    const { file, trail } = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    for (const specifier of runtimeImportSpecifiers(source)) {
      if (specifier.startsWith("node:") || NODE_BUILTINS.has(specifier)) {
        fail(
          "workflow-sandbox",
          `Node built-in "${specifier}" is imported by ${trail.join(" -> ")}. Workflow code must be deterministic and Node-free.`,
        );
        continue;
      }
      if (specifier.startsWith(".")) {
        const next = resolveLocalTs(file, specifier);
        if (next !== undefined && !visited.has(next)) {
          queue.push({ file: next, trail: [...trail, path.relative(root, next)] });
        }
      }
    }
  }
}

function checkExportsAndLicenses() {
  const requiredFiles = [
    "LICENSE",
    "NOTICE",
    "AGENTS.md",
    "CLAUDE.md",
    "src/vendor/eve/LICENSE",
    "src/vendor/eve/NOTICE",
    "src/vendor/durable-harness/LICENSE",
  ];
  for (const rel of requiredFiles) {
    if (!existsSync(path.join(root, rel))) {
      fail("repo-files", `Required file is missing: ${rel}`);
    }
  }

  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
    const entries = typeof target === "string" ? { default: target } : target;
    for (const [kind, relPath] of Object.entries(entries)) {
      if (typeof relPath !== "string") continue;
      if (!existsSync(path.join(root, relPath))) {
        fail("package-exports", `Export "${subpath}" (${kind}) points to missing file "${relPath}". Run \`pnpm build\`.`);
      }
    }
  }
}

function checkDocSizes() {
  const MAX_DOC_BYTES = 20_000;
  const baselinePath = path.join(root, "scripts/doc-size-baseline.json");
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : {};
  const docs = walkFiles(path.join(root, "docs"), (file) => file.endsWith(".md") || file.endsWith(".mdx"));
  for (const file of docs) {
    const rel = path.relative(root, file).replaceAll("\\", "/");
    const size = statSync(file).size;
    const limit = typeof baseline[rel] === "number" ? baseline[rel] : MAX_DOC_BYTES;
    if (size > limit) {
      fail(
        "doc-size",
        `${rel} is ${size} bytes (limit ${limit}). Keep doc pages <= ${MAX_DOC_BYTES} bytes so coding agents can read them in one tool call.`,
      );
    }
  }
}

function checkNoInternalRefs() {
  const forbidden = [
    { pattern: /\bnautilus-os\b/i, label: "nautilus-os" },
    { pattern: /\bNautilus monorepo\b/i, label: "Nautilus monorepo" },
    { pattern: /\bNautilus applies\b/i, label: "Nautilus applies" },
    { pattern: /\bCompany OS\b/i, label: "Company OS" },
    { pattern: /\bnautComputers\b/, label: "nautComputers" },
    { pattern: /\bcompany-brain\b/i, label: "company-brain" },
    { pattern: /\bapplies for Compass\b/i, label: "applies for Compass" },
    { pattern: /\bPOS back[- ]office\b/i, label: "POS back-office" },
    { pattern: /\bSplashtop\b/i, label: "Splashtop" },
    { pattern: /\bDenCar\b/i, label: "DenCar" },
    { pattern: /\bsonny'?s\b/i, label: "Sonny's" },
    { pattern: /\borg_nautilus\b/i, label: "org_nautilus" },
  ];
  const files = [
    path.join(root, "README.md"),
    path.join(root, "pnpm-workspace.yaml"),
    ...walkFiles(path.join(root, "docs"), (file) => file.endsWith(".md") || file.endsWith(".mdx")),
    ...walkFiles(path.join(root, "src"), (file) => file.endsWith(".ts") || file.endsWith(".tsx")),
    ...walkFiles(path.join(root, "test"), (file) => !file.includes(`${path.sep}fixtures${path.sep}histories${path.sep}`) && (file.endsWith(".ts") || file.endsWith(".tsx"))),
  ].filter((file) => existsSync(file));

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const rel = path.relative(root, file).replaceAll("\\", "/");
    for (const { pattern, label } of forbidden) {
      if (pattern.test(content)) {
        fail("internal-ref", `${rel} contains internal reference "${label}". Use generic public examples instead.`);
      }
    }
  }
}

function checkNoTrackedEnvFiles() {
  let tracked = "";
  try {
    tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
  } catch {
    return;
  }
  for (const file of tracked.split("\n").filter(Boolean)) {
    const base = path.basename(file);
    if ((base === ".env" || base.startsWith(".env.")) && base !== ".env.example") {
      fail("env-secret", `Tracked env file "${file}" must not be committed. Add secrets locally and document keys in .env.example.`);
    }
  }
}

checkWorkflowSandboxPurity();
checkExportsAndLicenses();
checkDocSizes();
checkNoInternalRefs();
checkNoTrackedEnvFiles();

if (failures.length > 0) {
  console.error("Invariant guard failed:\n" + failures.map((item) => `  - ${item}`).join("\n"));
  process.exit(1);
}
console.log("guard:invariants passed (workflow sandbox, package exports, doc budgets, OSS hygiene).");
