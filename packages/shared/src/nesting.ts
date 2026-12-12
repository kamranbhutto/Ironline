/**
 * Sheet nesting: lay flat parts out on metal sheets, count the sheets a batch of jobs needs, the
 * yield and the off-cut left at the end of the last sheet.
 *
 * Two parts:
 *  1. `flatFromDxf` reads a part's flat pattern from a parsed DXF (lines, polylines with bulges,
 *     circles, arcs) into millimetres: its size, net area, cut length, pierces and outline paths.
 *  2. `nestParts` places parts on sheets. Each part takes its bounding box plus the gap between
 *     parts (turned 90° when that fits better). Parts are packed from the left end of the sheet so
 *     what is left over is one clean strip at the right end, which can be kept as a remnant.
 *
 * Packing on the bounding box is exact for rectangular blanks and safe (it never over-promises)
 * for odd shapes. It plans sheets, cost and stock; the cutting program on the machine may still
 * fit shapes closer with its own true-shape nesting.
 *
 * Lengths are millimetres, areas mm². A sheet's length runs along x, its width along y.
 */

// ── Flat pattern from a DXF ─────────────────────────────────────────────────

export type DxfPoint = { x: number; y: number; bulge?: number };
export type DxfEntity = {
  type: string;
  vertices?: DxfPoint[];
  shape?: boolean;
  closed?: boolean;
  center?: DxfPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
};
export type DxfDoc = { header?: Record<string, unknown>; entities: DxfEntity[] };

export const DRAWING_UNITS = ["mm", "cm", "m", "in", "ft"] as const;
export type DrawingUnit = (typeof DRAWING_UNITS)[number];
const UNIT_MM: Record<DrawingUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** The unit the DXF says it was drawn in ($INSUNITS), or null when it does not say. */
export function dxfUnits(doc: DxfDoc): DrawingUnit | null {
  const code = Number(doc.header?.["$INSUNITS"]);
  return ({ 1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m" } as Record<number, DrawingUnit>)[code] ?? null;
}

export interface FlatPattern {
  source: "dxf" | "rect";
  attachmentId?: string | null;
  fileName?: string | null;
  /** The unit the drawing was read in. */
  units: DrawingUnit;
  /** Bounding box, mm. */
  w: number;
  h: number;
  /** Net area (outline minus holes), mm². The bounding box area when the outline is not closed. */
  area: number;
  /** True when `area` comes from closed outlines. */
  areaExact: boolean;
  /** Total cut length, mm. */
  cut: number;
  /** Separate cuts the machine starts (outline + holes). */
  pierces: number;
  /** SVG paths in mm, origin at the top-left of the bounding box, y down. */
  paths: string[];
}

/** One drawable piece of a drawing, in drawing units, y up. */
type Prim =
  | { kind: "poly"; pts: DxfPoint[]; closed: boolean }
  | { kind: "circle"; c: DxfPoint; r: number }
  | { kind: "arc"; c: DxfPoint; r: number; a0: number; a1: number };

const TAU = Math.PI * 2;
const sweepOf = (a0: number, a1: number) => {
  let s = a1 - a0;
  while (s <= 0) s += TAU;
  return s;
};

/** Arc from a polyline bulge between p and q: centre, radius, start angle and signed sweep. */
function bulgeArc(p: DxfPoint, q: DxfPoint, bulge: number) {
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(q.x - p.x, q.y - p.y);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
  // Distance from the chord midpoint to the centre, on the left for a counter-clockwise bulge.
  const d = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)) * Math.sign(bulge) * (Math.abs(theta) > Math.PI ? -1 : 1);
  const nx = -(q.y - p.y) / chord, ny = (q.x - p.x) / chord;
  const c = { x: mx + nx * d, y: my + ny * d };
  return { c, r, a0: Math.atan2(p.y - c.y, p.x - c.x), sweep: theta };
}

/** Points where an arc reaches its extremes, for the bounding box. */
function arcExtremes(c: DxfPoint, r: number, a0: number, sweep: number): DxfPoint[] {
  const out = [{ x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0) }, { x: c.x + r * Math.cos(a0 + sweep), y: c.y + r * Math.sin(a0 + sweep) }];
  const lo = Math.min(a0, a0 + sweep), hi = Math.max(a0, a0 + sweep);
  for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) {
    const a = k * (Math.PI / 2);
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

function primitives(doc: DxfDoc): Prim[] {
  const out: Prim[] = [];
  for (const e of doc.entities ?? []) {
    if ((e.type === "LINE" || e.type === "LWPOLYLINE" || e.type === "POLYLINE") && e.vertices && e.vertices.length >= 2) {
      const v = e.vertices;
      const first = v[0]!, last = v[v.length - 1]!;
      const closed = !!(e.shape || e.closed) || (v.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6);
      out.push({ kind: "poly", pts: v, closed });
    } else if (e.type === "CIRCLE" && e.center && e.radius) {
      out.push({ kind: "circle", c: e.center, r: e.radius });
    } else if (e.type === "ARC" && e.center && e.radius && e.startAngle != null && e.endAngle != null) {
      out.push({ kind: "arc", c: e.center, r: e.radius, a0: e.startAngle, a1: e.endAngle });
    }
  }
  return out;
}

/** Shoelace area of a closed polyline, counting bulge segments as their arc. */
function polyArea(pts: DxfPoint[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
    if (p.bulge) {
      const { r, sweep } = bulgeArc(p, q, p.bulge);
      // Circular segment between the chord and the arc, signed like the bulge.
      a += 2 * Math.sign(sweep) * ((r * r) / 2) * (Math.abs(sweep) - Math.sin(Math.abs(sweep)));
    }
  }
  return a / 2;
}

/**
 * Read a flat pattern from a parsed DXF. `units` overrides the drawing's own unit; with neither,
 * millimetres are assumed. Throws when the drawing has nothing to cut.
 */
export function flatFromDxf(doc: DxfDoc, units?: DrawingUnit | null): FlatPattern {
  const unit: DrawingUnit = units ?? dxfUnits(doc) ?? "mm";
  const k = UNIT_MM[unit];
  const prims = primitives(doc);
  if (!prims.length) throw new Error("No lines, arcs or circles found in this DXF");

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (p: DxfPoint) => {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  };
  let cut = 0;
  const loops: number[] = [];
  let loose = false;
  for (const p of prims) {
    if (p.kind === "circle") {
      grow({ x: p.c.x - p.r, y: p.c.y - p.r }); grow({ x: p.c.x + p.r, y: p.c.y + p.r });
      cut += TAU * p.r;
      loops.push(Math.PI * p.r * p.r);
    } else if (p.kind === "arc") {
      const s = sweepOf(p.a0, p.a1);
      arcExtremes(p.c, p.r, p.a0, s).forEach(grow);
      cut += p.r * s;
      loose = true;
    } else {
      const n = p.pts.length;
      const segs = p.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = p.pts[i]!, b = p.pts[(i + 1) % n]!;
        grow(a);
        if (a.bulge) {
          const arc = bulgeArc(a, b, a.bulge);
          arcExtremes(arc.c, arc.r, arc.a0, arc.sweep).forEach(grow);
          cut += arc.r * Math.abs(arc.sweep);
        } else {
          cut += Math.hypot(b.x - a.x, b.y - a.y);
        }
      }
      grow(p.pts[n - 1]!);
      if (p.closed) loops.push(Math.abs(polyArea(p.pts)));
      else loose = true;
    }
  }

  // Paths: shift to the top-left corner, flip y (SVG is y down), scale to mm.
  const X = (x: number) => +((x - minX) * k).toFixed(3);
  const Y = (y: number) => +((maxY - y) * k).toFixed(3);
  const paths: string[] = [];
  for (const p of prims) {
    if (p.kind === "circle") {
      const r = +(p.r * k).toFixed(3);
      paths.push(`M${X(p.c.x - p.r)},${Y(p.c.y)}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`);
    } else if (p.kind === "arc") {
      const s = sweepOf(p.a0, p.a1), r = +(p.r * k).toFixed(3);
      const sx = p.c.x + p.r * Math.cos(p.a0), sy = p.c.y + p.r * Math.sin(p.a0);
      const ex = p.c.x + p.r * Math.cos(p.a0 + s), ey = p.c.y + p.r * Math.sin(p.a0 + s);
      paths.push(`M${X(sx)},${Y(sy)}A${r},${r} 0 ${s > Math.PI ? 1 : 0},0 ${X(ex)},${Y(ey)}`);
    } else {
      const n = p.pts.length;
      const segs = p.closed ? n : n - 1;
      let d = `M${X(p.pts[0]!.x)},${Y(p.pts[0]!.y)}`;
      for (let i = 0; i < segs; i++) {
        const a = p.pts[i]!, b = p.pts[(i + 1) % n]!;
        if (a.bulge) {
          const arc = bulgeArc(a, b, a.bulge);
          const r = +(arc.r * k).toFixed(3);
          // Counter-clockwise in the drawing is counter-clockwise on screen after the flip: sweep 0.
          d += `A${r},${r} 0 ${Math.abs(arc.sweep) > Math.PI ? 1 : 0},${arc.sweep > 0 ? 0 : 1} ${X(b.x)},${Y(b.y)}`;
        } else {
          d += `L${X(b.x)},${Y(b.y)}`;
        }
      }
      if (p.closed) d += "Z";
      paths.push(d);
    }
  }

  const w = +((maxX - minX) * k).toFixed(3), h = +((maxY - minY) * k).toFixed(3);
  // Net area: the biggest closed loop is the outline, every other closed loop a hole in it.
  let area = w * h, exact = false;
  if (loops.length && !loose) {
    const sorted = [...loops].sort((a, b) => b - a);
    area = (sorted[0]! - sorted.slice(1).reduce((a, b) => a + b, 0)) * k * k;
    exact = area > 0;
    if (!exact) area = w * h;
  }
  return {
    source: "dxf",
    units: unit,
    w,
    h,
    area: +area.toFixed(1),
    areaExact: exact,
    cut: +(cut * k).toFixed(1),
    pierces: Math.max(1, loops.length + (loose ? 1 : 0)),
    paths,
  };
}

/** A plain rectangular blank. */
export function flatRect(w: number, h: number): FlatPattern {
  return { source: "rect", units: "mm", w, h, area: w * h, areaExact: true, cut: 2 * (w + h), pierces: 1, paths: [`M0,0L${w},0L${w},${h}L0,${h}Z`] };
}

// ── Sheets and units ────────────────────────────────────────────────────────

/** Square millimetres in one unit of an area unit of measure; "sheet"/"ea" count whole sheets. */
const AREA_UNITS: Record<string, number> = {
  mm2: 1, "mm²": 1, cm2: 100, "cm²": 100, m2: 1e6, "m²": 1e6, sqm: 1e6,
  in2: 645.16, "in²": 645.16, sqin: 645.16, ft2: 92903.04, "ft²": 92903.04, sqft: 92903.04,
};
const COUNT_UNITS = ["sheet", "sheets", "ea", "each", "pc", "pcs", "plate", "feuille", "tôle"];

/** Can sheets in this unit of measure be nested? (an area unit or a sheet count) */
export function nestableUnit(uom: string) {
  const u = uom.trim().toLowerCase();
  return u in AREA_UNITS || COUNT_UNITS.includes(u);
}

/**
 * Stock quantity (in the material's unit) for `area` mm² of a material whose full sheet is
 * `fullArea` mm². Null when the unit is neither an area nor a sheet count.
 */
export function areaToQty(area: number, uom: string, fullArea: number): number | null {
  const u = uom.trim().toLowerCase();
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
