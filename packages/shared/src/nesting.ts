/**
 * Sheet nesting: lay flat parts out on metal sheets, count the sheets a batch of jobs needs, the
 * yield and the off-cut left at the end of the last sheet.
 *
 * Flat patterns are read from and written to DXF in dxf.ts. `nestParts` places parts on sheets. Each part takes its bounding box plus the gap between
 *     parts (turned 90° when that fits better). Parts are packed from the left end of the sheet so
 *     what is left over is one clean strip at the right end, which can be kept as a remnant.
 *
 * Packing on the bounding box is exact for rectangular blanks and safe (it never over-promises)
 * for odd shapes. It plans sheets, cost and stock; the cutting program on the machine may still
 * fit shapes closer with its own true-shape nesting.
 *
 * Lengths are millimetres, areas mm². A sheet's length runs along x, its width along y.
 */

// ── Sheets and units ────────────────────────────────────────────────────────

/** Square millimetres in one unit of an area unit of measure; "sheet"/"ea" count whole sheets. */
const AREA_UNITS: Record<string, number> = {
  mm2: 1, "mm²": 1, cm2: 100, "cm²": 100, m2: 1e6, "m²": 1e6, sqm: 1e6,
  in2: 645.16, "in²": 645.16, sqin: 645.16, ft2: 92903.04, "ft²": 92903.04, sqft: 92903.04,
};
const COUNT_UNITS = ["sheet", "sheets", "ea", "each", "pc", "pcs", "plate", "plates", "feuille", "feuilles", "tole", "toles", "tôle", "tôles"];
/** "Sq. ft" and "sqft" are the same unit. */
const unitKey = (uom: string) => uom.trim().toLowerCase().replace(/[\s.]/g, "");

/** Can sheets in this unit of measure be nested? (an area unit or a sheet count) */
export function nestableUnit(uom: string) {
  const u = unitKey(uom);
  return u in AREA_UNITS || COUNT_UNITS.includes(u);
}

/**
 * Stock quantity (in the material's unit) for `area` mm² of a material whose full sheet is
 * `fullArea` mm². Null when the unit is neither an area nor a sheet count.
 */
export function areaToQty(area: number, uom: string, fullArea: number): number | null {
  const u = unitKey(uom);
  if (u in AREA_UNITS) return area / AREA_UNITS[u]!;
  if (COUNT_UNITS.includes(u)) return fullArea > 0 ? area / fullArea : null;
  return null;
}

/** "1250 x 2500", "48×96 in" … → [length, width] in mm, longest first. Null when not a size. */
export function parseSheetSize(text: string | null | undefined): [number, number] | null {
  const m = /(\d+(?:[.,]\d+)?)\s*(?:mm)?\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m|in|"|ft)?/i.exec(text ?? "");
  if (!m) return null;
  const unit = (m[3] ?? "mm").toLowerCase();
  const k = unit === '"' || unit === "in" ? 25.4 : unit === "ft" ? 304.8 : unit === "cm" ? 10 : unit === "m" ? 1000 : 1;
  const a = Number(m[1]!.replace(",", ".")) * k, b = Number(m[2]!.replace(",", ".")) * k;
  if (!(a > 0 && b > 0)) return null;
  return [Math.max(a, b), Math.min(a, b)];
}

// ── Packing parts on sheets ─────────────────────────────────────────────────

export interface NestStock {
  key: string;
  /** Sheet length (x) and width (y), mm. */
  l: number;
  w: number;
  /** How many of these sheets there are; Infinity for sheets still to buy. */
  count: number;
  remnant: boolean;
  /** The stock lot the sheet comes from; null when it has to be bought. */
  lotId: string | null;
}

export interface NestPartIn {
  /** The nest line this part belongs to. */
  key: string;
  w: number;
  h: number;
  qty: number;
  /** May be turned 90° (default true). */
  rotate?: boolean;
}

export interface Placement {
  key: string;
  x: number;
  y: number;
  /** Size as placed (after any turn), mm. */
  w: number;
  h: number;
  rot: 0 | 90;
}

export interface NestedSheet {
  stockKey: string;
  lotId: string | null;
  remnant: boolean;
  l: number;
  w: number;
  placements: Placement[];
  /** Length used from the left end, edge margin included, mm. */
  usedL: number;
  /** Strip left at the right end, worth keeping as a remnant; null when too small. */
  offcut: { l: number; w: number } | null;
  /** Bounding-box area of the parts on this sheet, mm². */
  partArea: number;
}

export interface NestOptions {
  /** Space between parts (kerf plus web), mm. */
  gap?: number;
  /** Space kept clear along the sheet edges, mm. */
  margin?: number;
  /** Smallest strip (both sides) kept as a remnant, mm. */
  minOffcut?: number;
}

export interface NestResult {
  sheets: NestedSheet[];
  /** Parts that fit no sheet at all, even turned. */
  tooBig: string[];
  /** Parts not placed because the stock ran out (only when no "to buy" sheet was given). */
  unplaced: { key: string; qty: number }[];
}

type Free = { x: number; y: number; w: number; h: number };

/** One sheet, packed with the maximal-rectangles method, leftmost position first. */
class SheetPacker {
  free: Free[];
  constructor(w: number, h: number) {
    this.free = [{ x: 0, y: 0, w, h }];
  }
  /** Leftmost, then lowest, spot for a w × h box, trying the turn when allowed. */
  find(w: number, h: number, rotate: boolean): { x: number; y: number; turned: boolean } | null {
    let best: { x: number; y: number; turned: boolean } | null = null;
    for (const f of this.free) {
      for (const turned of rotate && w !== h ? [false, true] : [false]) {
        const bw = turned ? h : w, bh = turned ? w : h;
        if (bw <= f.w + 1e-9 && bh <= f.h + 1e-9) {
          if (!best || f.x < best.x - 1e-9 || (Math.abs(f.x - best.x) < 1e-9 && f.y < best.y)) best = { x: f.x, y: f.y, turned };
        }
      }
    }
    return best;
  }
  place(r: Free) {
    const next: Free[] = [];
    for (const f of this.free) {
      if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) {
        next.push(f);
        continue;
      }
      if (r.x > f.x) next.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h });
      if (r.x + r.w < f.x + f.w) next.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - r.x - r.w, h: f.h });
      if (r.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y });
      if (r.y + r.h < f.y + f.h) next.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - r.y - r.h });
    }
    // Drop free rectangles held inside another one.
    this.free = next.filter((a, i) => a.w > 1e-6 && a.h > 1e-6 && !next.some((b, j) => j !== i && b.x <= a.x + 1e-9 && b.y <= a.y + 1e-9 && b.x + b.w >= a.x + a.w - 1e-9 && b.y + b.h >= a.y + a.h - 1e-9 && (j < i || b.w * b.h > a.w * a.h + 1e-9)));
  }
}

/**
 * Place every part on sheets, using the stock in the order given (put remnants first to use them
 * up). A stock entry with count Infinity stands for sheets still to buy, so everything that fits
 * a sheet gets placed. Bigger parts go first.
 */
/** Most pieces one nest may hold (keeps the work bounded; a real laser run is far below it). */
export const MAX_NEST_PIECES = 20000;

export function nestParts(parts: NestPartIn[], stock: NestStock[], opts: NestOptions = {}): NestResult {
  const pieces = parts.reduce((a, p) => a + Math.max(0, Math.round(p.qty)), 0);
  if (pieces > MAX_NEST_PIECES) throw new RangeError(`At most ${MAX_NEST_PIECES} parts in one nest`);
  if (parts.some((p) => p.qty > 0 && !(p.w >= 1 && p.h >= 1))) throw new RangeError("Parts must be at least 1 mm on each side");
  const gap = opts.gap ?? 5, margin = opts.margin ?? 10, minOffcut = opts.minOffcut ?? 300;
  const fits = (p: NestPartIn, s: { l: number; w: number }) => {
    const L = s.l - 2 * margin, W = s.w - 2 * margin;
    return (p.w <= L && p.h <= W) || (p.rotate !== false && p.h <= L && p.w <= W);
  };
  const tooBig = parts.filter((p) => p.qty > 0 && !stock.some((s) => fits(p, s))).map((p) => p.key);
  // One entry per piece, biggest first; equal sizes stay together.
  const queue = parts
    .filter((p) => p.qty > 0 && !tooBig.includes(p.key))
    .sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h || a.key.localeCompare(b.key))
    .flatMap((p) => Array.from({ length: Math.round(p.qty) }, () => p));

  const sheets: NestedSheet[] = [];
  const left = stock.map((s) => s.count);
  let si = 0;
  while (queue.length && si < stock.length) {
    if (left[si]! <= 0) {
      si++;
      continue;
    }
    const s = stock[si]!;
    // Usable area grows by one gap so the last part in a row may touch the margin.
    const packer = new SheetPacker(s.l - 2 * margin + gap, s.w - 2 * margin + gap);
    const placements: Placement[] = [];
    const failed = new Set<string>();
    for (let i = 0; i < queue.length; ) {
      const p = queue[i]!;
      const sizeKey = `${p.w}x${p.h}x${p.rotate !== false}`;
      if (failed.has(sizeKey)) {
        i++;
        continue;
      }
      const spot = packer.find(p.w + gap, p.h + gap, p.rotate !== false);
      if (!spot) {
        failed.add(sizeKey);
        i++;
        continue;
      }
      const w = spot.turned ? p.h : p.w, h = spot.turned ? p.w : p.h;
      packer.place({ x: spot.x, y: spot.y, w: w + gap, h: h + gap });
      placements.push({ key: p.key, x: +(spot.x + margin).toFixed(3), y: +(spot.y + margin).toFixed(3), w, h, rot: spot.turned ? 90 : 0 });
      queue.splice(i, 1);
    }
    if (!placements.length) {
      // Nothing left fits this kind of sheet: move on to the next stock.
      si++;
      continue;
    }
    left[si]!--;
    const right = Math.max(...placements.map((p) => p.x + p.w));
    const usedL = right + margin;
    // The off-cut is parted off one gap after the last part.
    const strip = s.l - right - gap;
    sheets.push({
      stockKey: s.key,
      lotId: s.lotId,
      remnant: s.remnant,
      l: s.l,
      w: s.w,
      placements,
      usedL: +usedL.toFixed(1),
      offcut: strip >= minOffcut && s.w >= minOffcut ? { l: +strip.toFixed(1), w: s.w } : null,
      partArea: placements.reduce((a, p) => a + p.w * p.h, 0),
    });
  }
  const unplaced = new Map<string, number>();
  for (const p of queue) unplaced.set(p.key, (unplaced.get(p.key) ?? 0) + 1);
  return { sheets, tooBig, unplaced: [...unplaced].map(([key, qty]) => ({ key, qty })) };
}

/**
 * Area each nest line takes from the stock, mm²: every sheet's used area (the sheet less any
 * off-cut kept) shared by the lines on it in proportion to their parts' bounding-box area.
 */
export function lineSheetArea(sheets: NestedSheet[], keepOffcuts = true): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sheets) {
    const used = s.l * s.w - (keepOffcuts && s.offcut ? s.offcut.l * s.offcut.w : 0);
    for (const p of s.placements) out.set(p.key, (out.get(p.key) ?? 0) + (used * p.w * p.h) / s.partArea);
  }
  return out;
}
