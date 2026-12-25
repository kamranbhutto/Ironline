/**
 * DXF in and out for sheet-metal parts.
 *
 * Reading (`flatFromDxf`): turns a parsed DXF into a part's flat pattern in millimetres.
 *  - Lines, polylines (with arcs), arcs, circles, ellipses and splines are read, also inside blocks.
 *  - Loose lines and arcs whose ends meet are joined into closed outlines, which is how most CAD
 *    programs export a flat pattern.
 *  - Bend lines, engraving, dimensions and notes are left out by their layer name or line type, and
 *    the layers left out are reported so the user can check.
 *  - Shapes that cannot be read as cut lines (solids, regions) are refused rather than dropped:
 *    a missing shape would make the part look smaller than it is.
 *
 * Writing (`sheetDxf`, `flatDxf`): R12 DXF, the version cutting programs read most widely, in
 * millimetres. Parts keep their real outline, turned but never mirrored.
 */

export type DxfPoint = { x: number; y: number; bulge?: number };
export type DxfEntity = {
  type: string;
  layer?: string;
  lineType?: string;
  visible?: boolean;
  inPaperSpace?: boolean;
  extrusionDirectionZ?: number;
  extrusionDirection?: { z?: number };
  vertices?: DxfPoint[];
  shape?: boolean;
  closed?: boolean;
  center?: DxfPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: DxfPoint;
  axisRatio?: number;
  controlPoints?: DxfPoint[];
  fitPoints?: DxfPoint[];
  knotValues?: number[];
  weights?: number[];
  degreeOfSplineCurve?: number;
  name?: string;
  position?: DxfPoint;
  xScale?: number;
  yScale?: number;
  rotation?: number;
  columnCount?: number;
  rowCount?: number;
  columnSpacing?: number;
  rowSpacing?: number;
};
type DxfBlock = { position?: DxfPoint; entities?: DxfEntity[] };
export type DxfDoc = {
  header?: Record<string, unknown>;
  entities: DxfEntity[];
  blocks?: Record<string, DxfBlock>;
  tables?: { layer?: { layers?: Record<string, { visible?: boolean; frozen?: boolean }> } };
};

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
  /** Layers left out because they hold bend lines, engraving, dimensions or notes. */
  skippedLayers?: string[];
  /** Separate outlines in the file (more than 1: probably several parts in one drawing). */
  outlines?: number;
  /** False when the file did not say its unit and millimetres were assumed. */
  unitsKnown?: boolean;
}

export class DxfReadError extends Error {
  constructor(public reason: "empty" | "unsupported" | "too_complex", public detail = "") {
    super(reason === "empty" ? "No lines, arcs or circles found in this DXF" : reason === "unsupported" ? `This DXF holds shapes that are not cut lines: ${detail}` : "This DXF is too complex to read");
  }
}

/** One drawable piece in drawing units, y up. Arcs are bulges, as in a polyline. */
type Poly = { kind: "poly"; pts: DxfPoint[]; closed: boolean };
type Circle = { kind: "circle"; c: DxfPoint; r: number };
type Prim = Poly | Circle;

const TAU = Math.PI * 2;
const MAX_PIECES = 50_000;
const MAX_VISITS = 500_000;
/** Most points worked out for one file, counted before the work is done. */
const MAX_POINTS = 400_000;
/** Largest DXF worth reading, in bytes; a flat pattern is far smaller. */
export const MAX_DXF_BYTES = 20_000_000;
/** The turn from one angle to another, more than 0 and at most a full circle. */
const sweepOf = (from: number, to: number) => {
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new DxfReadError("empty");
  const s = (((to - from) % TAU) + TAU) % TAU;
  return s <= 1e-9 ? TAU : s;
};

/** Layers that are drawn on a flat pattern but not cut, in English and French CAD naming. */
const NOT_CUT_LAYER = /(^|[^a-z])(bend[a-z]*|fold[a-z]*|plis?|pliages?|etch[a-z]*|engrav[a-z]*|gravures?|marking|marquage|dims?|dimensions?|cotes?|cotations?|text[a-z]*|labels?|notes?|annotations?|cent(er|re)[a-z]*|axes?|construction|hidden|defpoints|tangents?|cartouche|arc_centers?)([^a-z]|$)/i;
const NOT_CUT_LINETYPE = /(center|centre|phantom|hidden|dash|axes?)/i;
/** Solid shapes that may be the part itself but have no cut lines we can follow. */
const UNSUPPORTED = ["REGION", "BODY", "3DSOLID", "SURFACE", "PLANESURFACE", "MLINE", "HELIX", "3DFACE", "MESH"];

/** Names of unsupported shapes in the ENTITIES section (the parser drops them without a word). */
function unsupportedIn(text: string) {
  const lines = text.split(/\r\n|\r|\n/);
  const found = new Set<string>();
  let inEntities = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i]!.trim(), v = lines[i + 1]!.trim();
    if (code === "2" && lines[i - 2 + 1]?.trim() === "SECTION") inEntities = v === "ENTITIES";
    else if (code === "0" && v === "ENDSEC") inEntities = false;
    else if (inEntities && code === "0" && UNSUPPORTED.includes(v)) found.add(v);
  }
  return [...found];
}

type Scanner = { next(): { code: number; value: unknown }; isEOF(): boolean };
/** Reads SPLINE with its weights, which the parser itself leaves out. Register it on the parser. */
export class SplineHandler {
  ForEntityName = "SPLINE" as const;
  parseEntity(scanner: Scanner, start: { code: number; value: unknown }) {
    const e: DxfEntity = { type: String(start.value), controlPoints: [], fitPoints: [], knotValues: [], weights: [] };
    let c = scanner.next();
    while (!scanner.isEOF()) {
      if (c.code === 0) break;
      const v = Number(c.value);
      if (c.code === 8) e.layer = String(c.value);
      else if (c.code === 6) e.lineType = String(c.value);
      else if (c.code === 67) e.inPaperSpace = v !== 0;
      else if (c.code === 70) e.closed = (v & 1) !== 0;
      else if (c.code === 71) e.degreeOfSplineCurve = v;
      else if (c.code === 40) e.knotValues!.push(v);
      else if (c.code === 41) e.weights!.push(v);
      else if (c.code === 10) e.controlPoints!.push({ x: v, y: 0 });
      else if (c.code === 20) e.controlPoints![e.controlPoints!.length - 1]!.y = v;
      else if (c.code === 11) e.fitPoints!.push({ x: v, y: 0 });
      else if (c.code === 21) e.fitPoints![e.fitPoints!.length - 1]!.y = v;
      c = scanner.next();
    }
    return e;
  }
}

/** Reads CIRCLE with its drawing direction, which the parser itself leaves out. */
export class CircleHandler {
  ForEntityName = "CIRCLE" as const;
  parseEntity(scanner: Scanner, start: { code: number; value: unknown }) {
    const e: DxfEntity = { type: String(start.value), center: { x: 0, y: 0 } };
    let c = scanner.next();
    while (!scanner.isEOF()) {
      if (c.code === 0) break;
      const v = Number(c.value);
      if (c.code === 8) e.layer = String(c.value);
      else if (c.code === 6) e.lineType = String(c.value);
      else if (c.code === 60) e.visible = v === 0;
      else if (c.code === 67) e.inPaperSpace = v !== 0;
      else if (c.code === 10) e.center!.x = v;
      else if (c.code === 20) e.center!.y = v;
      else if (c.code === 40) e.radius = v;
      else if (c.code === 230) e.extrusionDirectionZ = v;
      c = scanner.next();
    }
    return e;
  }
}

/** A DXF parser (the dxf-parser package) with our own handlers for what it leaves out. */
type ParserLike = { registerEntityHandler(h: unknown): void; parseSync(text: string): unknown };
/** Parse a DXF's text and read its flat pattern. */
export function readFlat(Parser: new () => unknown, text: string, units?: DrawingUnit | null): FlatPattern {
  const parser = new Parser() as ParserLike;
  parser.registerEntityHandler(SplineHandler);
  parser.registerEntityHandler(CircleHandler);
  const doc = parser.parseSync(text) as DxfDoc | null;
  if (!doc) throw new Error("Empty drawing");
  return flatFromDxf(doc, units, text);
}

/** An arc as bulged points, split so no piece is more than half a turn. */
function arcPoly(c: DxfPoint, r: number, a0: number, sweep: number): DxfPoint[] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.PI - 1e-9));
  const bulge = Math.tan(sweep / n / 4);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + (sweep * i) / n;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), ...(i < n ? { bulge } : {}) };
  });
}

/** Points along a NURBS curve (de Boor in homogeneous coordinates). */
function splinePoints(e: DxfEntity): DxfPoint[] {
  const cp = e.controlPoints ?? [], fit = e.fitPoints ?? [], knots = e.knotValues ?? [];
  const p = Math.max(1, Math.min(11, e.degreeOfSplineCurve ?? 3));
  if (cp.length <= p || knots.length !== cp.length + p + 1) {
    // Only fit points: a smooth curve through them (Catmull-Rom).
    if (fit.length < 2) return cp.length >= 2 ? cp : [];
    const at = (i: number) => fit[Math.max(0, Math.min(fit.length - 1, i))]!;
    const out: DxfPoint[] = [];
    for (let i = 0; i < fit.length - 1; i++) {
      for (let s = 0; s < 12; s++) {
        const t = s / 12, [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        const f = (k: "x" | "y") => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
        out.push({ x: f("x"), y: f("y") });
      }
    }
    return [...out, { ...fit[fit.length - 1]! }];
  }
  const w = (i: number) => (e.weights?.length === cp.length ? e.weights[i]! || 1 : 1);
  const spans: number[] = [];
  for (let k = p; k < cp.length; k++) if (knots[k + 1]! > knots[k]!) spans.push(k);
  const per = Math.max(4, Math.min(24, Math.ceil(4000 / Math.max(1, spans.length))));
  const evalAt = (k: number, u: number): DxfPoint => {
    const d = Array.from({ length: p + 1 }, (_, j) => {
      const i = j + k - p, wi = w(i);
      return [cp[i]!.x * wi, cp[i]!.y * wi, wi] as [number, number, number];
    });
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const lo = knots[j + k - p]!, hi = knots[j + 1 + k - r]!;
        const a = hi > lo ? (u - lo) / (hi - lo) : 0;
        for (let m = 0; m < 3; m++) d[j]![m] = (1 - a) * d[j - 1]![m]! + a * d[j]![m]!;
      }
    }
    return { x: d[p]![0] / d[p]![2], y: d[p]![1] / d[p]![2] };
  };
  const out: DxfPoint[] = [];
  for (const k of spans) for (let s = 0; s < per; s++) out.push(evalAt(k, knots[k]! + ((knots[k + 1]! - knots[k]!) * s) / per));
  const last = spans[spans.length - 1];
  if (last != null) out.push(evalAt(last, knots[last + 1]!));
  return out;
}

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
const hasArc = (p: DxfPoint, q: DxfPoint) => !!p.bulge && Math.abs(p.bulge) > 1e-9 && Math.hypot(q.x - p.x, q.y - p.y) > 1e-12;

/** Points where an arc reaches its extremes, for the bounding box. */
function arcExtremes(c: DxfPoint, r: number, a0: number, sweep: number): DxfPoint[] {
  const out = [{ x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0) }, { x: c.x + r * Math.cos(a0 + sweep), y: c.y + r * Math.sin(a0 + sweep) }];
  const lo = Math.min(a0, a0 + sweep), hi = Math.max(a0, a0 + sweep);
  for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) out.push({ x: c.x + r * Math.cos(k * (Math.PI / 2)), y: c.y + r * Math.sin(k * (Math.PI / 2)) });
  return out;
}

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
type Mat = [number, number, number, number, number, number];
const ID: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m: Mat, p: DxfPoint): DxfPoint => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

/** Same scale in x and y, no skew: a circle stays a circle. */
function keepsArcs(m: Mat) {
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  return Math.abs(sx - sy) < 1e-6 * Math.max(sx, sy) && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-6 * sx * sy;
}

/** Move, turn, scale or mirror a piece; arcs stay arcs unless the scale differs in x and y. */
function transform(p: Prim, m: Mat): Prim {
  if (m === ID) return p;
  const sx = Math.hypot(m[0], m[1]), similar = keepsArcs(m);
  if (p.kind === "circle") {
    if (similar) return { kind: "circle", c: ap(m, p.c), r: p.r * sx };
    return { kind: "poly", closed: true, pts: Array.from({ length: 96 }, (_, i) => ap(m, { x: p.c.x + p.r * Math.cos((TAU * i) / 96), y: p.c.y + p.r * Math.sin((TAU * i) / 96) })) };
  }
  if (similar) {
    const flip = m[0] * m[3] - m[1] * m[2] < 0 ? -1 : 1;
    return { ...p, pts: p.pts.map((q) => ({ ...ap(m, q), ...(q.bulge ? { bulge: q.bulge * flip } : {}) })) };
  }
  return { ...p, pts: flatten(p).map((q) => ap(m, q)) };
}

/** A piece as straight steps only. */
function flatten(p: Poly): DxfPoint[] {
  const out: DxfPoint[] = [];
  p.pts.forEach((a, i) => {
    out.push({ x: a.x, y: a.y });
    const b = p.pts[i + 1] ?? (p.closed ? p.pts[0]! : null);
    if (!b || !hasArc(a, b)) return;
    const { c, r, a0, sweep } = bulgeArc(a, b, a.bulge!);
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
    for (let k = 1; k < n; k++) out.push({ x: c.x + r * Math.cos(a0 + (sweep * k) / n), y: c.y + r * Math.sin(a0 + (sweep * k) / n) });
  });
  return out;
}

function readEntities(doc: DxfDoc, keepAll: boolean) {
  const prims: Prim[] = [];
  const skipped = new Set<string>();
  const layers = doc.tables?.layer?.layers ?? {};
  let visited = 0, points = 0;
  const add = (p: Prim, m: Mat) => {
    if (prims.length >= MAX_PIECES) throw new DxfReadError("too_complex");
    // A stretched arc becomes many short lines (see flatten): counted before they are made.
    if (m !== ID && !keepsArcs(m)) points += p.kind === "circle" ? 96 : 48 * p.pts.filter((q) => q.bulge).length;
    if (points > MAX_POINTS) throw new DxfReadError("too_complex");
    prims.push(transform(p, m));
  };
  // Counts everything looked at, so blocks inside blocks cannot multiply the work without limit.
  const walk = (list: DxfEntity[], m0: Mat, depth: number, blockLayer?: string) => {
    if (++visited > MAX_VISITS) throw new DxfReadError("too_complex");
    for (const e of list) {
      if (++visited > MAX_VISITS) throw new DxfReadError("too_complex");
      if (e.inPaperSpace || e.visible === false) continue;
      // Layer 0 inside a block takes the layer the block is placed on.
      const layer = (e.layer && e.layer !== "0" ? e.layer : blockLayer ?? e.layer) ?? "0";
      const known = ["LINE", "LWPOLYLINE", "POLYLINE", "CIRCLE", "ARC", "ELLIPSE", "SPLINE", "INSERT"].includes(e.type);
      if (!known) continue;
      if (layers[layer]?.frozen || layers[layer]?.visible === false) {
        skipped.add(layer);
        continue;
      }
      if (!keepAll && e.type !== "INSERT" && (NOT_CUT_LAYER.test(layer) || (e.lineType && NOT_CUT_LINETYPE.test(e.lineType)))) {
        skipped.add(layer === "0" ? e.lineType ?? layer : layer);
        continue;
      }
      points += e.type === "SPLINE" ? 24 * (e.controlPoints?.length ?? 0) + 12 * (e.fitPoints?.length ?? 0) : e.type === "ARC" || e.type === "ELLIPSE" ? 96 : e.vertices?.length ?? 1;
      if (points > MAX_POINTS) throw new DxfReadError("too_complex");
      // Drawn from behind (extrusion 0,0,-1): the shape's own x axis points the other way.
      const back = e.type !== "LINE" && e.type !== "ELLIPSE" && e.type !== "SPLINE" && ((e.extrusionDirectionZ ?? 1) < 0 || (e.extrusionDirection?.z ?? 1) < 0);
      const m = back ? mul(m0, [-1, 0, 0, 1, 0, 0]) : m0;
      if ((e.type === "LINE" || e.type === "LWPOLYLINE" || e.type === "POLYLINE") && e.vertices && e.vertices.length >= 2) {
        const v = e.vertices.map((q) => ({ x: q.x, y: q.y, ...(q.bulge ? { bulge: q.bulge } : {}) }));
        add({ kind: "poly", pts: v, closed: !!(e.shape || e.closed) }, m);
      } else if (e.type === "CIRCLE" && e.center && e.radius) {
        add({ kind: "circle", c: e.center, r: e.radius }, m);
      } else if (e.type === "ARC" && e.center && e.radius && e.startAngle != null && e.endAngle != null) {
        const s = sweepOf(e.startAngle, e.endAngle);
        add(s > TAU - 1e-6 ? { kind: "circle", c: e.center, r: e.radius } : { kind: "poly", pts: arcPoly(e.center, e.radius, e.startAngle, s), closed: false }, m);
      } else if (e.type === "ELLIPSE" && e.center && e.majorAxisEndPoint) {
        const a = e.majorAxisEndPoint, k = e.axisRatio ?? 1, t0 = e.startAngle ?? 0;
        const s = sweepOf(t0, e.endAngle ?? TAU);
        const full = s > TAU - 1e-6, n = Math.max(8, Math.ceil((96 * s) / TAU));
        const pts = Array.from({ length: full ? n : n + 1 }, (_, i) => {
          const t = t0 + (s * i) / n, c = Math.cos(t), q = Math.sin(t) * k;
          return { x: e.center!.x + a.x * c - a.y * q, y: e.center!.y + a.y * c + a.x * q };
        });
        add({ kind: "poly", pts, closed: full }, m);
      } else if (e.type === "SPLINE") {
        const pts = splinePoints(e);
        if (pts.length >= 2) add({ kind: "poly", pts, closed: !!e.closed }, m);
      } else if (e.type === "INSERT" && e.name && depth < 8) {
        const block = doc.blocks?.[e.name];
        if (!block?.entities) continue;
        const t = ((e.rotation ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
        const sx = e.xScale ?? 1, sy = e.yScale ?? 1, at = e.position ?? { x: 0, y: 0 }, base = block.position ?? { x: 0, y: 0 };
        const cols = Math.max(1, e.columnCount ?? 1), rows = Math.max(1, e.rowCount ?? 1);
        if (cols * rows > MAX_PIECES) throw new DxfReadError("too_complex");
        for (let i = 0; i < cols; i++) {
          for (let j = 0; j < rows; j++) {
            const ox = i * (e.columnSpacing ?? 0), oy = j * (e.rowSpacing ?? 0);
            const place: Mat = [c, s, -s, c, at.x + ox * c - oy * s, at.y + ox * s + oy * c];
            walk(block.entities, mul(mul(m, place), [sx, 0, 0, sy, -base.x * sx, -base.y * sy]), depth + 1, layer);
          }
        }
      }
    }
  };
  walk(doc.entities ?? [], ID, 0);
  return { prims, skipped: [...skipped].sort() };
}

const reversed = (pts: DxfPoint[]): DxfPoint[] => pts.map((_, i) => {
  const p = pts[pts.length - 1 - i]!, before = pts[pts.length - 2 - i];
  return { x: p.x, y: p.y, ...(before?.bulge ? { bulge: -before.bulge } : {}) };
});

/** Halfway along by count: the middle point, or the middle of the middle step. Same from either end. */
function middleOf(pts: DxfPoint[]): DxfPoint {
  const n = pts.length;
  if (n % 2) return pts[(n - 1) / 2]!;
  const a = pts[n / 2 - 1]!, b = pts[n / 2]!, k = (a.bulge ?? 0) / 2;
  return { x: (a.x + b.x) / 2 + k * (b.y - a.y), y: (a.y + b.y) / 2 - k * (b.x - a.x) };
}

/** Join open pieces whose ends meet (within `tol`), so loose lines and arcs become closed outlines. */
function join(prims: Prim[], tol: number): Prim[] {
  const done: Prim[] = [];
  const seen = new Set<string>();
  const open: Poly[] = [];
  const near = (a: DxfPoint, b: DxfPoint) => Math.hypot(a.x - b.x, a.y - b.y) <= tol;
  const r = (n: number) => Math.round(n / tol);
  for (const p of prims) {
    if (p.kind === "circle") {
      const k = `c${r(p.c.x)},${r(p.c.y)},${r(p.r)}`;
      if (!seen.has(k)) done.push(p);
      seen.add(k);
      continue;
    }
    const a = p.pts[0]!, b = p.pts[p.pts.length - 1]!;
    if (p.closed) done.push(p);
    else if (p.pts.length > 2 && near(a, b)) done.push({ kind: "poly", pts: p.pts.slice(0, -1), closed: true });
    else if (near(a, b)) continue; // a dot
    else {
      // The same line drawn twice is cut once.
      const ends = [`${r(a.x)},${r(a.y)}`, `${r(b.x)},${r(b.y)}`].sort().join("|");
      const mid = middleOf(p.pts);
      const k = p.pts.length === 2 && !a.bulge ? ends : `${ends}|${r(mid.x)},${r(mid.y)}|${p.pts.length}`;
      if (seen.has(k)) continue;
      seen.add(k);
      open.push(p);
    }
  }
  const cells = new Map<string, number[]>();
  const cell = (q: DxfPoint, dx = 0, dy = 0) => `${Math.floor(q.x / tol) + dx},${Math.floor(q.y / tol) + dy}`;
  open.forEach((p, i) => [p.pts[0]!, p.pts[p.pts.length - 1]!].forEach((q) => cells.set(cell(q), [...(cells.get(cell(q)) ?? []), i])));
  const used = new Array<boolean>(open.length).fill(false);
  const nextAt = (q: DxfPoint) => {
    for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) for (const i of cells.get(cell(q, dx, dy)) ?? []) {
      if (used[i]) continue;
      const pts = open[i]!.pts;
      if (near(pts[0]!, q)) return { i, pts };
      if (near(pts[pts.length - 1]!, q)) return { i, pts: reversed(pts) };
    }
    return null;
  };
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let pts = [...open[i]!.pts];
    let closed = false;
    for (const pass of [0, 1]) {
      while (!closed) {
        const n = nextAt(pts[pts.length - 1]!);
        if (!n) break;
        used[n.i] = true;
        pts.pop();
        for (const q of n.pts) pts.push(q);
        closed = pts.length > 2 && near(pts[0]!, pts[pts.length - 1]!);
      }
      if (closed || pass) break;
      pts = reversed(pts);
    }
    if (closed) pts.pop();
    done.push({ kind: "poly", pts, closed });
  }
  return done;
}

/** Shoelace area of a closed polyline, counting bulge segments as their arc. */
function polyArea(pts: DxfPoint[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
    if (hasArc(p, q)) {
      const { r, sweep } = bulgeArc(p, q, p.bulge!);
      // Circular segment between the chord and the arc, signed like the bulge.
      a += 2 * Math.sign(sweep) * ((r * r) / 2) * (Math.abs(sweep) - Math.sin(Math.abs(sweep)));
    }
  }
  return a / 2;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

/**
 * Read a flat pattern from a parsed DXF. `units` overrides the drawing's own unit; with neither,
 * millimetres are assumed. Pass the file's text too, so shapes the parser drops are noticed.
 * Throws a DxfReadError when there is nothing to cut or a shape cannot be read.
 */
export function flatFromDxf(doc: DxfDoc, units?: DrawingUnit | null, text?: string): FlatPattern {
  const own = dxfUnits(doc);
  const unit: DrawingUnit = units ?? own ?? "mm";
  const k = UNIT_MM[unit];
  const bad = text ? unsupportedIn(text) : [];
  if (bad.length) throw new DxfReadError("unsupported", bad.join(", "));
  let { prims: raw, skipped } = readEntities(doc, false);
  // Everything sits on a layer that looks like bends or notes: then that is the part.
  if (!raw.length) ({ prims: raw, skipped } = readEntities(doc, true));
  const prims = join(raw, 0.05 / k);
  if (!prims.length) throw new DxfReadError("empty");

  let cut = 0;
  const loops: { area: number; box: Box }[] = [];
  let open = 0;
  const all: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (b: Box, p: DxfPoint) => {
    b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x); b.y0 = Math.min(b.y0, p.y); b.y1 = Math.max(b.y1, p.y);
  };
  for (const p of prims) {
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    if (p.kind === "circle") {
      grow(box, { x: p.c.x - p.r, y: p.c.y - p.r }); grow(box, { x: p.c.x + p.r, y: p.c.y + p.r });
      cut += TAU * p.r;
      loops.push({ area: Math.PI * p.r * p.r, box });
    } else {
      const n = p.pts.length;
      p.pts.forEach((q) => grow(box, q));
      for (let i = 0; i < (p.closed ? n : n - 1); i++) {
        const a = p.pts[i]!, b = p.pts[(i + 1) % n]!;
        if (hasArc(a, b)) {
          const arc = bulgeArc(a, b, a.bulge!);
          arcExtremes(arc.c, arc.r, arc.a0, arc.sweep).forEach((q) => grow(box, q));
          cut += arc.r * Math.abs(arc.sweep);
        } else {
          cut += Math.hypot(b.x - a.x, b.y - a.y);
        }
      }
      if (p.closed) loops.push({ area: Math.abs(polyArea(p.pts)), box });
      else open++;
    }
    grow(all, { x: box.x0, y: box.y0 }); grow(all, { x: box.x1, y: box.y1 });
  }

  // Paths: shift to the top-left corner, flip y (SVG is y down), scale to mm.
  const X = (x: number) => +((x - all.x0) * k).toFixed(3);
  const Y = (y: number) => +((all.y1 - y) * k).toFixed(3);
  const paths = prims.map((p) => {
    if (p.kind === "circle") {
      const r = +(p.r * k).toFixed(3);
      return `M${X(p.c.x - p.r)},${Y(p.c.y)}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
    }
    const n = p.pts.length;
    let d = `M${X(p.pts[0]!.x)},${Y(p.pts[0]!.y)}`;
    for (let i = 0; i < (p.closed ? n : n - 1); i++) {
      const a = p.pts[i]!, b = p.pts[(i + 1) % n]!;
      if (hasArc(a, b)) {
        const arc = bulgeArc(a, b, a.bulge!);
        const r = +(arc.r * k).toFixed(3);
        // Counter-clockwise in the drawing is counter-clockwise on screen after the flip: sweep 0.
        d += `A${r},${r} 0 ${Math.abs(arc.sweep) > Math.PI + 1e-9 ? 1 : 0},${arc.sweep > 0 ? 0 : 1} ${X(b.x)},${Y(b.y)}`;
      } else {
        d += `L${X(b.x)},${Y(b.y)}`;
      }
    }
    return p.closed ? `${d}Z` : d;
  });

  const w = +((all.x1 - all.x0) * k).toFixed(3), h = +((all.y1 - all.y0) * k).toFixed(3);
  // Net area: a loop inside another one's box is a hole in it; the others are outlines.
  const slack = 0.05 / k;
  const inside = (a: Box, b: Box) => a.x0 >= b.x0 - slack && a.y0 >= b.y0 - slack && a.x1 <= b.x1 + slack && a.y1 <= b.y1 + slack;
  const outer: typeof loops = [];
  let holes = 0;
  for (const l of [...loops].sort((a, b) => b.area - a.area)) {
    if (outer.some((o) => inside(l.box, o.box))) holes += l.area;
    else outer.push(l);
  }
  const net = (outer.reduce((a, l) => a + l.area, 0) - holes) * k * k;
  // Open lines are fine inside a closed outline (slits, marks); outside it the outline is not whole.
  const covered = outer.length > 0 && inside(all, outer.reduce((b, l) => (grow(b, { x: l.box.x0, y: l.box.y0 }), grow(b, { x: l.box.x1, y: l.box.y1 }), b), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } as Box));
  const exact = covered && net > 0;
  return {
    source: "dxf",
    units: unit,
    unitsKnown: !!(units ?? own),
    w,
    h,
    area: +(exact ? net : w * h).toFixed(1),
    areaExact: exact,
    cut: +(cut * k).toFixed(1),
    pierces: Math.max(1, loops.length + open),
    paths,
    ...(skipped.length ? { skippedLayers: skipped } : {}),
    outlines: Math.max(1, outer.length),
  };
}

/** A plain rectangular blank. */
export function flatRect(w: number, h: number): FlatPattern {
  return { source: "rect", units: "mm", w, h, area: w * h, areaExact: true, cut: 2 * (w + h), pierces: 1, paths: [`M0,0L${w},0L${w},${h}L0,${h}Z`] };
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** Back from one of our own SVG paths to a drawable piece (y still down). */
function fromPath(d: string): Prim {
  const circle = /^M(-?[\d.]+),(-?[\d.]+)a([\d.]+),/.exec(d);
  if (circle) return { kind: "circle", c: { x: Number(circle[1]) + Number(circle[3]), y: Number(circle[2]) }, r: Number(circle[3]) };
  const pts: DxfPoint[] = [];
  let closed = false;
  for (const m of d.matchAll(/([MLAZ])([^MLAZ]*)/g)) {
    const v = (m[2]!.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    if (m[1] === "Z") closed = true;
    else if (m[1] === "A") {
      const p = pts[pts.length - 1]!, q = { x: v[5]!, y: v[6]! };
      const half = Math.asin(Math.min(1, Math.hypot(q.x - p.x, q.y - p.y) / (2 * v[0]!)));
      const theta = v[3] ? TAU - 2 * half : 2 * half;
      p.bulge = Math.tan(theta / 4) * (v[4] ? 1 : -1); // y is down here, so the sense is the other way round
      pts.push(q);
    } else pts.push({ x: v[0]!, y: v[1]! });
  }
  // The closing step is written out in the path; the last point repeats the first.
  const a = pts[0]!, b = pts[pts.length - 1]!;
  if (closed && pts.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) < 0.002) pts.pop();
  return { kind: "poly", pts, closed };
}

const f = (n: number) => String(+n.toFixed(4));
/** DXF text is one plain line: no line breaks (they would start a new tag) and ASCII only. */
const plain = (s: string) => s.normalize("NFD").replace(/[^\x20-\x7e]/g, "").slice(0, 200);

class DxfWriter {
  out: (string | number)[] = [];
  constructor(layers: { name: string; color: number }[], w: number, h: number) {
    this.out.push(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 9, "$EXTMIN", 10, 0, 20, 0, 9, "$EXTMAX", 10, f(w), 20, f(h), 0, "ENDSEC");
    this.out.push(0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LTYPE", 70, 1, 0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, 0, 0, "ENDTAB");
    this.out.push(0, "TABLE", 2, "LAYER", 70, layers.length);
    for (const l of layers) this.out.push(0, "LAYER", 2, l.name, 70, 0, 62, l.color, 6, "CONTINUOUS");
    this.out.push(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  }
  piece(layer: string, p: Prim) {
    if (p.kind === "circle") {
      this.out.push(0, "CIRCLE", 8, layer, 10, f(p.c.x), 20, f(p.c.y), 30, 0, 40, f(p.r));
      return;
    }
    this.out.push(0, "POLYLINE", 8, layer, 66, 1, 10, 0, 20, 0, 30, 0, 70, p.closed ? 1 : 0);
    for (const q of p.pts) this.out.push(0, "VERTEX", 8, layer, 10, f(q.x), 20, f(q.y), 30, 0, ...(q.bulge ? [42, String(+q.bulge.toFixed(8))] : []));
    this.out.push(0, "SEQEND", 8, layer);
  }
  text(layer: string, x: number, y: number, size: number, s: string) {
    this.out.push(0, "TEXT", 8, layer, 10, f(x), 20, f(y), 30, 0, 40, f(size), 1, plain(s));
  }
  end() {
    return [...this.out, 0, "ENDSEC", 0, "EOF", ""].join("\r\n");
  }
}

/** One part's flat pattern as a DXF in millimetres, on layer CUT. */
export function flatDxf(flat: Pick<FlatPattern, "w" | "h" | "paths">): string {
  const w = new DxfWriter([{ name: "CUT", color: 7 }], flat.w, flat.h);
  for (const d of flat.paths) w.piece("CUT", transform(fromPath(d), [1, 0, 0, -1, 0, flat.h]));
  return w.end();
}

export interface SheetLayout {
  l: number;
  w: number;
  placements: { key: string; x: number; y: number; w: number; h: number; rot: 0 | 90 }[];
  offcut?: { l: number; w: number } | null;
}

/** Lines whose flat pattern no longer has the size it was laid out with. */
export function changedFlats(sheets: SheetLayout[], flats: Record<string, Pick<FlatPattern, "w" | "h"> | null | undefined>): string[] {
  const out = new Set<string>();
  for (const s of sheets) for (const p of s.placements) {
    const flat = flats[p.key], [w, h] = p.rot === 90 ? [p.h, p.w] : [p.w, p.h];
    if (!flat || Math.abs(flat.w - w) > 0.01 || Math.abs(flat.h - h) > 0.01) out.add(p.key);
  }
  return [...out];
}

/**
 * One laid-out sheet as a DXF in millimetres, origin at the sheet's lower-left corner:
 * layer CUT the parts' real outlines, SHEET the sheet's edge, OFFCUT the line to part off the
 * remnant, LABEL the part names. Only CUT is meant to be cut.
 */
export function sheetDxf(sheet: SheetLayout, flats: Record<string, Pick<FlatPattern, "w" | "h" | "paths"> | null | undefined>, labels: Record<string, string> = {}): string {
  const changed = changedFlats([sheet], flats);
  if (changed.length) throw new Error(`Flat pattern changed since the layout: ${changed.join(", ")}`);
  const w = new DxfWriter([{ name: "CUT", color: 7 }, { name: "SHEET", color: 8 }, { name: "OFFCUT", color: 3 }, { name: "LABEL", color: 5 }], sheet.l, sheet.w);
  w.piece("SHEET", { kind: "poly", closed: true, pts: [{ x: 0, y: 0 }, { x: sheet.l, y: 0 }, { x: sheet.l, y: sheet.w }, { x: 0, y: sheet.w }] });
  if (sheet.offcut) w.piece("OFFCUT", { kind: "poly", closed: false, pts: [{ x: sheet.l - sheet.offcut.l, y: 0 }, { x: sheet.l - sheet.offcut.l, y: sheet.w }] });
  const pieces = new Map<string, Prim[]>();
  for (const p of sheet.placements) {
    if (!pieces.has(p.key)) pieces.set(p.key, flats[p.key]!.paths.map(fromPath));
    // In the layout (y down), then flipped to the drawing's y up. Together with the flip made when
    // the part was read, the part is turned but never mirrored.
    const place: Mat = p.rot === 90 ? [0, 1, -1, 0, p.x + p.w, p.y] : [1, 0, 0, 1, p.x, p.y];
    const m = mul([1, 0, 0, -1, 0, sheet.w], place);
    for (const q of pieces.get(p.key)!) w.piece("CUT", transform(q, m));
    const size = Math.min(p.w / 8, p.h / 4, 20);
    if (labels[p.key] && size >= 2) w.text("LABEL", p.x + p.w / 2 - (labels[p.key]!.length * size * 0.8) / 2, sheet.w - p.y - p.h / 2 - size / 2, size, labels[p.key]!);
  }
  return w.end();
}
