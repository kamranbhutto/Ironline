#!/usr/bin/env node
/**
 * Finds text people would read that is not translated, and French entries that are missing
 * or do not match. Run from apps/web:  node scripts/i18n-check.mjs [file ...]
 *
 * Reports:
 *  - text  : JSX text or a text attribute (label, placeholder, title, aria-label, …) not inside tr()
 *  - prop  : a string in an object property such as label/title/hint that has no French entry
 *            (fine when it is shown with tr(x.label) and the French is added)
 *  - key   : tr("…") / trn(…) text with no French entry
 *  - vars  : French entry whose {placeholders} differ from the English
 *  - dup   : the same English key given different French in two dictionary files
 * Skip a line on purpose with a comment containing  i18n-ignore  on that line or the line above.
 * Exit code 1 when anything is reported.
 */
import { parse } from "@babel/parser";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = new URL("../src/", import.meta.url).pathname;
const TR_FUNCS = new Set(["tr", "trc", "trn", "trJsx", "trServer", "trStatus", "label"]);
const TEXT_ATTRS = new Set(["label", "placeholder", "title", "aria-label", "alt", "hint", "sub", "note", "description", "text", "tooltip", "header", "empty", "emptyText", "confirmText", "heading", "caption", "help", "subtitle", "message"]);
const TEXT_PROPS = new Set(["label", "title", "hint", "description", "text", "placeholder", "note", "sub", "help", "empty", "caption", "heading", "subtitle", "message", "tip", "unitLabel"]);
const WORDS = /[A-Za-z]{2,}/;

const walkDir = (d) => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? (f === "i18n" ? [] : walkDir(p)) : /\.(tsx?|mjs)$/.test(f) && !/\.test\./.test(f) && !f.endsWith(".d.ts") ? [p] : [];
});

const parseFile = (file) => parse(readFileSync(file, "utf8"), { sourceType: "module", plugins: ["jsx", "typescript"], errorRecovery: true });

function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== "string") return;
  if (visit(node, parents) === false) return;
  const next = [...parents, node];
  for (const k of Object.keys(node)) {
    if (k === "loc" || k === "leadingComments" || k === "trailingComments" || k === "innerComments") continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => walk(c, visit, next));
    else if (v && typeof v.type === "string") walk(v, visit, next);
  }
}

const calleeName = (c) => c.type === "Identifier" ? c.name : c.type === "MemberExpression" && c.property.type === "Identifier" ? c.property.name : null;
const literalText = (n) => n.type === "StringLiteral" ? n.value : n.type === "TemplateLiteral" && n.expressions.length === 0 ? n.quasis[0].value.cooked : null;
const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

// French dictionary
const FR = new Map();
const DUPS = [];
const frDir = join(SRC, "i18n/fr");
for (const f of readdirSync(frDir).filter((f) => f.endsWith(".ts"))) {
  walk(parseFile(join(frDir, f)), (n) => {
    if (n.type === "ObjectProperty" && n.value.type === "StringLiteral") {
      const k = n.key.type === "StringLiteral" ? n.key.value : n.key.type === "Identifier" ? n.key.name : null;
      if (k != null) {
        const prev = FR.get(k);
        if (prev && prev.value !== n.value.value) DUPS.push(`i18n/fr/${f}  dup  ${JSON.stringify(k)}: ${JSON.stringify(prev.value)} (${prev.file}) vs ${JSON.stringify(n.value.value)}`);
        FR.set(k, { value: n.value.value, file: f });
      }
    }
  });
}

const args = process.argv.slice(2);
const files = args.length ? args.map((a) => (a.startsWith("/") ? a : join(process.cwd(), a))) : walkDir(SRC);
const out = [];
if (!process.argv.slice(2).length) out.push(...DUPS);
const usedKeys = new Map();

for (const file of files) {
  const source = readFileSync(file, "utf8").split("\n");
  const ignored = (line) => /i18n-ignore/.test(source[line - 1] ?? "") || /i18n-ignore/.test(source[line - 2] ?? "");
  const rel = relative(join(SRC, ".."), file);
  const report = (kind, node, text) => {
    const line = node.loc.start.line;
    if (!ignored(line)) out.push(`${rel}:${line}  ${kind}  ${JSON.stringify(text.trim().slice(0, 90))}`);
  };
  walk(parseFile(file), (n, parents) => {
    if (n.type === "CallExpression" && TR_FUNCS.has(calleeName(n.callee))) {
      const name = calleeName(n.callee);
      const keys = name === "trn" || name === "trc" ? n.arguments.slice(1, name === "trn" ? 3 : 2) : n.arguments.slice(0, 1);
      for (const a of keys) {
        const t = a && literalText(a);
        if (t != null && name !== "label" && name !== "trStatus") usedKeys.set(t, `${rel}:${a.loc.start.line}`);
      }
      return false; // text inside tr() is handled
    }
    if (n.type === "JSXText" && WORDS.test(n.value)) report("text", n, n.value);
    if (n.type === "JSXExpressionContainer" && parents.at(-1)?.type !== "JSXAttribute") {
      const t = literalText(n.expression);
      if (t != null && WORDS.test(t)) report("text", n, t);
      if (n.expression.type === "TemplateLiteral" && n.expression.quasis.some((q) => WORDS.test(q.value.cooked ?? ""))) report("text", n, n.expression.quasis.map((q) => q.value.cooked).join("…"));
    }
    if (n.type === "JSXAttribute" && TEXT_ATTRS.has(n.name.name) && n.value) {
      const v = n.value.type === "JSXExpressionContainer" ? n.value.expression : n.value;
      const t = literalText(v);
      if (t != null && WORDS.test(t)) report("text", n, t);
      if (v.type === "TemplateLiteral" && v.quasis.some((q) => WORDS.test(q.value.cooked ?? ""))) report("text", n, v.quasis.map((q) => q.value.cooked).join("…"));
      if (v.type === "ConditionalExpression") for (const b of [v.consequent, v.alternate]) { const bt = literalText(b); if (bt != null && WORDS.test(bt)) report("text", b, bt); }
    }
    if (n.type === "JSXExpressionContainer" && n.expression.type === "ConditionalExpression" && parents.at(-1)?.type !== "JSXAttribute") {
      for (const b of [n.expression.consequent, n.expression.alternate]) { const bt = literalText(b); if (bt != null && WORDS.test(bt)) report("text", b, bt); }
    }
    if (n.type === "ObjectProperty" && n.key.type === "Identifier" && TEXT_PROPS.has(n.key.name)) {
      const t = literalText(n.value);
      if (t != null && WORDS.test(t) && !FR.has(t)) report("prop", n, t);
    }
  });
}

for (const [k, where] of usedKeys) {
  const f = FR.get(k);
  if (!f) out.push(`${where}  key  ${JSON.stringify(k)}`);
  else if (vars(k) !== vars(f.value)) out.push(`i18n/fr/${f.file}  vars  ${JSON.stringify(k)} → ${JSON.stringify(f.value)}`);
}
if (!args.length) {
  for (const [k, f] of FR) if (vars(k) !== vars(f.value) && !usedKeys.has(k)) out.push(`i18n/fr/${f.file}  vars  ${JSON.stringify(k)} → ${JSON.stringify(f.value)}`);
}

console.log(out.join("\n"));
console.log(`\n${out.length} to fix (${FR.size} French entries, ${usedKeys.size} texts in tr()).`);
process.exit(out.length ? 1 : 0);
