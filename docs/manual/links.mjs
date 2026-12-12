#!/usr/bin/env node
/**
 * One-page diagram of how the sections are linked (English and French), for customers.
 * Same content as docs/LINKS.md, in plain words.
 *
 *   PLAYWRIGHT=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
 *   node docs/manual/links.mjs <output folder>
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const out = process.argv[2];
if (!out) throw new Error("Give the output folder");
const { chromium } = await import(process.env.PLAYWRIGHT);

// Each step: [section, what it does, what it checks before letting the next step happen]
const T = {
  en: {
    file: "Ironline-links-EN.pdf",
    title: "Ironline: how every section is linked",
    sub: "Each section takes its data from the one before and checks the others. Nothing moves forward until what it depends on is really there.",
    feeds: "Feeds the delivery date",
    side: ["Parts: steps on work centers, bill of materials", "Stock: on hand, kept for open jobs", "Purchase orders: what is on the way, and when", "Vendors: lead time, minimum order", "Work centers: hours a day, work already queued"],
    check: "Checks:",
    steps: [
      ["Quote", "Priced from the part's steps and materials.", "Delivery date: free stock → purchase orders → vendor lead time → each work center's queue. Shows what to buy and by when."],
      ["Won → Sales order", "Each line gets its due date: calculated, as quoted, or chosen.", "Warns in red if the quoted date is earlier than the shop can make it. The calculation is kept in the order log."],
      ["Job", "One per order line; pieces made in house get their own jobs.", "No job for a cancelled, shipped or closed order. A new job only for the parts still missing."],
      ["Buying plan → Purchase order", "What the jobs need, minus stock and orders on the way.", "Vendor minimum applied; due date = today + lead time."],
      ["Receiving", "Goods go into stock as lots, with heat number and cost.", "Not before the due date without an early-arrival note. Never more than ordered. The rest can be closed short."],
      ["Release → Shop floor", "The job holds the stock it needs, in release order.", "Pick only from free stock. A step waits for its material and its pieces."],
      ["Nesting (sheet parts)", "Parts from several jobs laid out on the same sheets.", "Remnants first, then stock, then sheets to buy; the sheet each job takes goes to the buying plan. Cutting issues the sheets, keeps the off-cuts and counts the parts."],
      ["Steps done → Job complete", "Good parts, scrap and hours on every step.", "Complete only when every step is done. Scrap shows as missing parts, with a button to make them."],
      ["Shipping", "Ships what is made.", "Never more than made minus shipped. The order is ready only when nothing is missing."],
    ],
  },
  fr: {
    file: "Ironline-liens-FR.pdf",
    title: "Ironline : comment chaque module est lié",
    sub: "Chaque module prend ses données du précédent et vérifie les autres. Rien n'avance tant que ce dont il dépend n'est pas vraiment là.",
    feeds: "Alimente la date de livraison",
    side: ["Pièces : étapes sur les postes, nomenclature", "Stock : disponible, réservé aux OF ouverts", "Commandes fournisseur : ce qui est en route, et quand", "Fournisseurs : délai, minimum de commande", "Postes : heures par jour, travail déjà en file"],
    check: "Vérifie :",
    steps: [
      ["Devis", "Chiffré à partir des étapes et des matières de la pièce.", "Date de livraison : stock libre → commandes fournisseur → délai fournisseur → file de chaque poste. Indique quoi acheter et pour quand."],
      ["Gagné → Commande client", "Chaque ligne reçoit sa date : calculée, celle du devis, ou choisie.", "Alerte en rouge si la date du devis est plus tôt que ce que l'atelier peut faire. Le calcul est gardé dans l'historique."],
      ["OF", "Un par ligne de commande ; les pièces fabriquées en interne ont leurs propres OF.", "Pas d'OF pour une commande annulée, expédiée ou clôturée. Un nouvel OF seulement pour les pièces manquantes."],
      ["Plan d'achat → Commande fournisseur", "Ce dont les OF ont besoin, moins le stock et ce qui est en route.", "Minimum du fournisseur appliqué ; date prévue = aujourd'hui + délai."],
      ["Réception", "La marchandise entre en stock en lots, avec n° de coulée et coût.", "Pas avant la date prévue sans note d'arrivée en avance. Jamais plus que commandé. Le reste peut être soldé."],
      ["Lancement → Atelier", "L'OF réserve le stock dont il a besoin, dans l'ordre de lancement.", "Prélèvement uniquement sur le stock libre. Une étape attend sa matière et ses pièces."],
      ["Imbrication (tôlerie)", "Les pièces de plusieurs OF placées sur les mêmes tôles.", "Chutes d'abord, puis stock, puis tôles à acheter ; la tôle de chaque OF va au plan d'achat. La découpe sort les tôles, garde les chutes et compte les pièces."],
      ["Étapes faites → OF terminé", "Pièces bonnes, rebut et heures à chaque étape.", "Terminé seulement quand toutes les étapes sont faites. Le rebut apparaît en pièces manquantes, avec un bouton pour les fabriquer."],
      ["Expédition", "Expédie ce qui est fabriqué.", "Jamais plus que fabriqué moins expédié. La commande n'est prête que quand rien ne manque."],
    ],
  },
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const html = (t) => `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: A4 landscape; margin: 12mm; }
body { font: 10.5px/1.35 Arial, sans-serif; color: #1b2330; margin: 0; }
h1 { font-size: 20px; margin: 0 0 3px; color: #1f3a8a; }
.sub { color: #5b6576; margin: 0 0 12px; font-size: 11px; }
.wrap { display: grid; grid-template-columns: 1fr 210px; gap: 14px; }
.flow { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px 22px; }
.step { position: relative; border: 1.5px solid #1f3a8a; border-radius: 8px; padding: 7px 9px; background: #fff; }
.step .n { display: inline-block; width: 17px; height: 17px; border-radius: 50%; background: #1f3a8a; color: #fff; text-align: center; font-weight: 700; font-size: 10px; line-height: 17px; margin-right: 5px; }
.step h2 { font-size: 12px; margin: 0 0 4px; display: flex; align-items: center; }
.step p { margin: 0 0 5px; }
.step .chk { background: #fdf3dc; border-radius: 5px; padding: 4px 6px; }
.step .chk b { color: #8a5a00; }
.step:not(:nth-child(4n)):not(:last-child)::after { content: "→"; position: absolute; right: -18px; top: 40%; font-size: 16px; color: #1f3a8a; font-weight: 700; }
.side { border: 1.5px dashed #6b7a90; border-radius: 8px; padding: 8px 10px; background: #f3f5f9; }
.side h3 { margin: 0 0 6px; font-size: 12px; color: #1f3a8a; }
.side li { margin-bottom: 5px; }
.side ul { padding-left: 15px; margin: 0; }
.row2 { margin-top: 2px; color: #5b6576; font-size: 9.5px; }
</style></head><body>
<h1>${esc(t.title)}</h1><p class="sub">${esc(t.sub)}</p>
<div class="wrap"><div class="flow">${t.steps
  .map(([h, what, chk], i) => `<div class="step"><h2><span class="n">${i + 1}</span>${esc(h)}</h2><p>${esc(what)}</p><div class="chk"><b>${esc(t.check)}</b> ${esc(chk)}</div></div>`)
  .join("")}</div>
<div class="side"><h3>${esc(t.feeds)}</h3><ul>${t.side.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div></div>
</body></html>`;

const browser = await chromium.launch({ executablePath: process.env.CHROME });
for (const t of Object.values(T)) {
  const file = join(out, t.file.replace(".pdf", ".html"));
  writeFileSync(file, html(t));
  const p = await browser.newPage();
  await p.goto(pathToFileURL(file).href);
  await p.pdf({ path: join(out, t.file), format: "A4", landscape: true, printBackground: true, margin: { top: "12mm", bottom: "12mm", left: "12mm", right: "12mm" } });
  await p.screenshot({ path: join(out, t.file.replace(".pdf", ".png")), fullPage: true });
  await p.close();
  console.log("wrote", join(out, t.file));
}
await browser.close();
