/** Files a nest gives to the machine and the operator: DXF per sheet, and a printable cut sheet. */
import { sheetDxf, type FlatPattern, type SheetLayout } from "@ironline/shared";
import { num } from "./format.ts";
import { locale, tr, trn } from "./i18n/index.ts";

export type Flats = Record<string, Pick<FlatPattern, "w" | "h" | "paths"> | null | undefined>;

export function saveFile(name: string, data: BlobPart, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A plain ZIP (files stored, not squeezed), so several sheets come down as one file. */
export function zip(files: { name: string; text: string }[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const local: Uint8Array[] = [], central: Uint8Array[] = [];
  let at = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text);
    const head = (sig: number, extra: number) => {
      const v = new DataView(new ArrayBuffer((extra ? 46 : 30) + name.length));
      let o = 0;
      const u16 = (n: number) => (v.setUint16(o, n, true), (o += 2));
      const u32 = (n: number) => (v.setUint32(o, n, true), (o += 4));
      u32(sig);
      if (extra) u16(20);
      u16(20); u16(0x0800); u16(0); u16(0); u16(0x21); // version, UTF-8 names, stored, time, date
      u32(crc32(data)); u32(data.length); u32(data.length); u16(name.length); u16(0);
      if (extra) { u16(0); u16(0); u16(0); u32(0); u32(at); }
      const out = new Uint8Array(v.buffer);
      out.set(name, o);
      return out;
    };
    const l = head(0x04034b50, 0);
    central.push(head(0x02014b50, 1));
    local.push(l, data);
    at += l.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, at, true);
  const all = [...local, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(at + size + 22);
  let o = 0;
  for (const p of all) (out.set(p, o), (o += p.length));
  return out;
}

/** Sheets with the same size and layout, once each with how many there are. */
export function groupSheets<T extends SheetLayout>(sheets: T[]) {
  const groups = new Map<string, { sheet: T; count: number; first: number }>();
  sheets.forEach((s, i) => {
    const sig = JSON.stringify([s.l, s.w, s.offcut ?? null, s.placements]);
    const g = groups.get(sig);
    if (g) g.count++;
    else groups.set(sig, { sheet: s, count: 1, first: i + 1 });
  });
  return [...groups.values()];
}

/** Download the sheets as DXF: one file for one layout, a ZIP for several. */
export function downloadNestDxf(name: string, sheets: SheetLayout[], flats: Flats, labels: Record<string, string>) {
  const files = groupSheets(sheets).map((g) => ({
    name: `${name}_${tr("sheet").normalize("NFD").replace(/[^a-z]/gi, "")}-${g.first}${g.count > 1 ? `_x${g.count}` : ""}.dxf`,
    text: sheetDxf(g.sheet, flats, labels),
  }));
  if (files.length === 1) saveFile(files[0]!.name, files[0]!.text, "application/dxf");
  else saveFile(`${name}_dxf.zip`, zip(files), "application/zip");
}

export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export type CutSheet = {
  title: string;
  sub: string;
  notes?: string | null;
  sheets: (SheetLayout & { lot?: string })[];
  flats: Flats;
  labels: Record<string, string>;
  /** What each key is, for the parts list. */
  parts: Record<string, { name: string; detail?: string }>;
};

/** Print the cut sheet: one page per layout with the drawing, the sheet to take and the parts on it. */
export function printCutSheet(c: CutSheet) {
  const w = window.open("", "_blank", "width=1100,height=800");
  if (!w) return;
  const pages = groupSheets(c.sheets).map((g) => {
    const s = g.sheet, st = s.l / 700;
    const lots = [...new Set(c.sheets.filter((x) => x.l === s.l && x.w === s.w && JSON.stringify(x.placements) === JSON.stringify(s.placements)).map((x) => x.lot).filter(Boolean))];
    const count = new Map<string, number>();
    for (const p of s.placements) count.set(p.key, (count.get(p.key) ?? 0) + 1);
    const drawn = s.placements.map((p) => {
      const t = p.rot === 90 ? `translate(${p.x + p.w} ${p.y}) rotate(90)` : `translate(${p.x} ${p.y})`;
      const size = Math.min(p.w / 7, p.h / 4, s.w / 22);
      return `<g transform="${t}">${(c.flats[p.key]?.paths ?? []).map((d) => `<path d="${esc(d)}"/>`).join("")}</g>${size > s.w / 90 ? `<text x="${p.x + p.w / 2}" y="${p.y + p.h / 2}" font-size="${size}" text-anchor="middle" dominant-baseline="middle" fill="#111" stroke="none">${esc(c.labels[p.key])}</text>` : ""}`;
    }).join("");
    const cutX = s.offcut ? s.l - s.offcut.l : null;
    return `<section><header><div><h1>${esc(c.title)}</h1><div class="m">${esc(c.sub)}</div></div><div class="r"><b>${esc(tr("Sheet {n}", { n: g.first }))}${g.count > 1 ? ` × ${g.count}` : ""}</b><div class="m">${esc(num(s.l, 0))} × ${esc(num(s.w, 0))} mm${lots.length ? ` · ${esc(lots.join(", "))}` : ""}</div></div></header>
<svg viewBox="${-st} ${-st} ${s.l + 2 * st} ${s.w + 2 * st}"><g fill="none" stroke="#111" stroke-width="${st}"><rect width="${s.l}" height="${s.w}" stroke="#888"/>${drawn}${cutX != null ? `<path d="M${cutX},0V${s.w}" stroke-dasharray="${st * 8} ${st * 5}"/><text x="${cutX + s.offcut!.l / 2}" y="${s.w / 2}" font-size="${Math.min(s.w / 14, s.offcut!.l / 9)}" text-anchor="middle" fill="#555" stroke="none">${esc(tr("Off-cut"))} ${esc(num(s.offcut!.l, 0))} × ${esc(num(s.offcut!.w, 0))}</text>` : ""}</g></svg>
<table><thead><tr><th></th><th>${esc(tr("Part"))}</th><th class="r">${esc(tr("Size, mm"))}</th><th class="r">${esc(tr("On this sheet"))}</th>${g.count > 1 ? `<th class="r">${esc(tr("On {n} sheets", { n: g.count }))}</th>` : ""}<th>${esc(tr("Counted"))}</th></tr></thead><tbody>${[...count].map(([k, q]) => `<tr><td><b>${esc(c.labels[k])}</b></td><td>${esc(c.parts[k]?.name)}<div class="m">${esc(c.parts[k]?.detail ?? "")}</div></td><td class="r">${esc(num(c.flats[k]?.w, 1))} × ${esc(num(c.flats[k]?.h, 1))}</td><td class="r"><b>${q}</b></td>${g.count > 1 ? `<td class="r">${q * g.count}</td>` : ""}<td class="box"></td></tr>`).join("")}</tbody></table>
${c.notes ? `<p><b>${esc(tr("Note"))}:</b> ${esc(c.notes)}</p>` : ""}<p class="m">${esc(trn(s.placements.length, "{n} part", "{n} parts"))} · ${esc(tr("Printed {when}", { when: new Date().toLocaleString(locale()) }))}</p></section>`;
  });
  w.document.write(`<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><title>${esc(c.title)}</title><style>@page{size:A4 landscape;margin:10mm}body{font:12px system-ui,sans-serif;color:#111;margin:0}section{break-after:page}section:last-child{break-after:auto}header{display:flex;justify-content:space-between;margin-bottom:8px}h1{font-size:20px;margin:0}.m{color:#555;font-size:11px}.r{text-align:right}svg{width:100%;max-height:115mm}table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border-bottom:1px solid #ccc;padding:4px 6px;text-align:left}th{font-size:10px;color:#555}.r,th.r,td.r{text-align:right}.box{width:80px;border:1px solid #999}</style></head><body>${pages.join("")}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
