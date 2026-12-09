#!/usr/bin/env node
/**
 * Builds the user manual PDFs (English and French) from content.mjs and the screenshots taken
 * by shoot.mjs.
 *
 *   PLAYWRIGHT=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
 *   node docs/manual/build.mjs <folder with screens/en and screens/fr>
 *
 * Writes Ironline-manual-EN.pdf and Manuel-Ironline-FR.pdf into that folder.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MANUAL } from "./content.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("Give the folder that holds screens/en and screens/fr");
const { chromium } = await import(process.env.PLAYWRIGHT);
const ROOT = new URL("../../", import.meta.url).pathname;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** «quoted» button names and "quoted" names in bold. */
const rich = (s) => esc(s).replace(/(«\s?[^»]+?\s?»|“[^”]+”)/g, "<b>$1</b>");

// English → French rows from the glossary tables.
const glossary = readFileSync(join(ROOT, "apps/web/src/i18n/GLOSSARY.md"), "utf8")
  .split("\n")
  .filter((l) => /^\| [^-|]/.test(l) && !/^\| English/.test(l))
  .map((l) => l.split("|").slice(1, 3).map((c) => c.trim()));

function page(lang) {
  const m = MANUAL[lang];
  const shot = (name) => pathToFileURL(join(dir, "screens", lang, `${name}.png`)).href;
  const toc = m.sections.map((s, i) => `<li><span>${i + 1}</span>${esc(s.title)}</li>`).join("");
  const chapters = m.sections
    .map(
      (s, i) => `
<section class="chapter">
  <h2><span class="n">${i + 1}</span>${esc(s.title)}</h2>
  ${s.text.map((p) => `<p>${rich(p)}</p>`).join("")}
  ${s.shot ? `<figure><img src="${shot(s.shot)}" alt=""></figure>` : ""}
  ${s.flow ? `<ol class="flow">${s.flow.map((f) => `<li><b>${esc(f[0])}</b><span>${rich(f[1])}</span></li>`).join("")}</ol>` : ""}
  <h3>${esc(m.step)}</h3>
  <ol>${s.steps.map((x) => `<li>${rich(x)}</li>`).join("")}</ol>
  ${s.tip ? `<aside><b>${esc(m.tip)}</b> ${rich(s.tip)}</aside>` : ""}
</section>`,
    )
    .join("");
  const rows = glossary.map(([en, fr]) => (lang === "fr" ? `<tr><td>${esc(en)}</td><td>${esc(fr)}</td></tr>` : `<tr><td>${esc(en)}</td><td>${esc(fr)}</td></tr>`)).join("");
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${esc(m.title)} — ${esc(m.subtitle)}</title>
<style>
  @page { size: A4; margin: 16mm 15mm 18mm; }
  :root { --ink: #1b2330; --muted: #5b6678; --accent: #2340a8; --line: #dfe4ec; --soft: #eef2fb; }
  * { box-sizing: border-box; }
  body { font-family: "Archivo", "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: var(--ink); font-size: 10.5pt; line-height: 1.5; margin: 0; }
  .cover { height: 260mm; display: flex; flex-direction: column; justify-content: space-between; page-break-after: always; }
  .cover .band { background: var(--accent); color: #fff; padding: 22mm 16mm; border-radius: 4mm; }
  .cover h1 { font-size: 34pt; margin: 0 0 4mm; letter-spacing: -0.5pt; }
  .cover .sub { font-size: 18pt; margin: 0; opacity: .92; }
  .cover .ed { color: var(--muted); font-size: 10pt; }
  .cover img { width: 100%; border-radius: 3mm; border: 1px solid var(--line); margin: 8mm 0; }
  .intro p { margin: 0 0 3mm; }
  h2 { font-size: 16pt; margin: 0 0 3mm; display: flex; align-items: baseline; gap: 3mm; color: var(--ink); }
  h2 .n { color: var(--accent); font-size: 13pt; min-width: 8mm; }
  h3 { font-size: 11pt; margin: 4mm 0 1.5mm; color: var(--accent); }
  .contents { page-break-after: always; }
  .contents ol { list-style: none; padding: 0; columns: 2; column-gap: 10mm; }
  .contents li { display: flex; padding: 1.6mm 0; border-bottom: 1px solid var(--line); break-inside: avoid; }
  .contents li span { flex: none; width: 8mm; color: var(--accent); font-weight: 600; }
  .chapter { page-break-before: always; }
  .chapter p { margin: 0 0 2.5mm; }
  figure { margin: 3mm 0; }
  figure img { width: 100%; max-height: 120mm; object-fit: contain; object-position: top left; border: 1px solid var(--line); border-radius: 2mm; }
  ol { margin: 0; padding-left: 6mm; }
  ol li { margin: 0 0 1.6mm; padding-left: 1mm; }
  ol.flow { list-style: none; padding: 0; margin: 3mm 0; counter-reset: f; }
  ol.flow li { display: grid; grid-template-columns: 42mm 1fr; gap: 4mm; padding: 2.2mm 0; border-bottom: 1px solid var(--line); break-inside: avoid; }
  ol.flow li b { color: var(--accent); }
  aside { margin-top: 3mm; background: var(--soft); border-left: 3px solid var(--accent); padding: 2.5mm 3.5mm; border-radius: 1.5mm; }
  .glossary { page-break-before: always; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
  th, td { text-align: left; padding: 1.3mm 2mm; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { background: var(--soft); }
  tr { break-inside: avoid; }
</style></head><body>
<div class="cover">
  <div class="band"><h1>${esc(m.title)}</h1><p class="sub">${esc(m.subtitle)}</p></div>
  <img src="${shot("02-home")}" alt="">
  <div class="intro">${m.intro.map((p) => `<p>${rich(p)}</p>`).join("")}<p class="ed">${esc(m.edition)}</p></div>
</div>
<div class="contents"><h2>${esc(m.contents)}</h2><ol>${toc}<li><span>${m.sections.length + 1}</span>${esc(m.glossaryTitle)}</li></ol></div>
${chapters}
<section class="glossary">
  <h2><span class="n">${m.sections.length + 1}</span>${esc(m.glossaryTitle)}</h2>
  <p>${esc(m.glossaryIntro)}</p>
  <table><thead><tr><th>${esc(m.glossaryHead[0])}</th><th>${esc(m.glossaryHead[1])}</th></tr></thead><tbody>${rows}</tbody></table>
</section>
</body></html>`;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME });
for (const lang of ["en", "fr"]) {
  const m = MANUAL[lang];
  const html = join(dir, `manual-${lang}.html`);
  writeFileSync(html, page(lang));
  const p = await browser.newPage();
  await p.goto(pathToFileURL(html).href);
  await p.waitForLoadState("networkidle");
  await p.pdf({
    path: join(dir, m.file),
    format: "A4",
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: `<div style="width:100%;font-size:8px;color:#8a94a6;padding:0 15mm;display:flex;justify-content:space-between;font-family:Arial,sans-serif"><span>${esc(m.title)} — ${esc(m.subtitle)}</span><span class="pageNumber"></span></div>`,
    margin: { top: "16mm", bottom: "18mm", left: "15mm", right: "15mm" },
  });
  await p.close();
  console.log("wrote", join(dir, m.file));
}
await browser.close();
