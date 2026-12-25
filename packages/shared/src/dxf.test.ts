import DxfParser from "dxf-parser";
import { describe, expect, it } from "vitest";
import { changedFlats, DxfReadError, flatDxf, flatRect, readFlat, sheetDxf, type FlatPattern } from "./dxf.ts";
import { nestParts } from "./nesting.ts";

/** A DXF from entity tag lists, the way CAD programs write them. */
const dxf = (ents: (string | number)[][], { unit = 4, blocks = [] as (string | number)[][] } = {}) =>
  [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, unit, 0, "ENDSEC", 0, "SECTION", 2, "BLOCKS", ...blocks.flat(), 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", ...ents.flat(), 0, "ENDSEC", 0, "EOF", ""].join("\n");
const line = (x1: number, y1: number, x2: number, y2: number, layer = "0") => [0, "LINE", 8, layer, 10, x1, 20, y1, 30, 0, 11, x2, 21, y2, 31, 0];
const arc = (x: number, y: number, r: number, a: number, b: number, layer = "0") => [0, "ARC", 8, layer, 10, x, 20, y, 30, 0, 40, r, 50, a, 51, b];
const circle = (x: number, y: number, r: number, layer = "0") => [0, "CIRCLE", 8, layer, 10, x, 20, y, 30, 0, 40, r];
const read = (t: string) => readFlat(DxfParser, t);

/** An L-shaped plate, one rounded corner, a hole off-centre: no symmetry, so a mirror would show. */
const L = [
  line(0, 0, 200, 0), line(200, 60, 200, 0), line(200, 60, 80, 60), line(80, 60, 80, 120),
  arc(60, 120, 20, 0, 90), line(60, 140, 0, 140), line(0, 140, 0, 0), circle(170, 30, 10),
];
const L_AREA = 200 * 60 + 80 * 80 - (400 - Math.PI * 100) - Math.PI * 100;

describe("reading CAD drawings", () => {
  it("joins loose lines and arcs, in any order and direction, into one outline", () => {
    const f = read(dxf(L));
    expect([f.w, f.h]).toEqual([200, 140]);
    expect(f.areaExact).toBe(true);
    expect(f.area).toBeCloseTo(L_AREA, 0);
    expect(f.pierces).toBe(2);
    expect(f.outlines).toBe(1);
  });

  it("leaves out bend lines, engraving and notes, and says so", () => {
    const f = read(dxf([...L, line(-50, 30, 250, 30, "IV_BEND"), line(0, 90, 300, 90, "Pliage"), line(5, 5, 20, 5, "GRAVURE")]));
    expect([f.w, f.h, f.pierces]).toEqual([200, 140, 2]);
    expect(f.skippedLayers).toEqual(["GRAVURE", "IV_BEND", "Pliage"]);
    // When everything sits on such a layer, that layer is the part.
    expect(read(dxf([circle(0, 0, 10, "NOTES")]))).toMatchObject({ w: 20, pierces: 1 });
    expect(read(dxf([...L, circle(20, 20, 5, "OUTER_PROFILES")])).skippedLayers).toBeUndefined();
  });

  it("reads ellipses and splines at their true size", () => {
    const e = read(dxf([[0, "ELLIPSE", 8, "0", 10, 50, 20, 50, 30, 0, 11, 0, 21, 40, 31, 0, 40, 0.5, 41, 0, 42, Math.PI * 2]]));
    expect(e.w).toBeCloseTo(40, 1);
    expect(e.h).toBeCloseTo(80, 1);
    expect(e.area).toBeCloseTo(Math.PI * 40 * 20, -2);
    // A half circle of radius 50 as a rational spline, closed with a line: only right with its weights.
    const s = Math.SQRT1_2;
    const f = read(dxf([
      [0, "SPLINE", 8, "0", 70, 12, 71, 2, 72, 8, 73, 5, ...[0, 0, 0, 1, 1, 2, 2, 2].flatMap((k) => [40, k]), ...[1, s, 1, s, 1].flatMap((w) => [41, w]),
        ...[[50, 0], [50, 50], [0, 50], [-50, 50], [-50, 0]].flatMap(([x, y]) => [10, x!, 20, y!, 30, 0])],
      line(-50, 0, 50, 0),
    ]));
    expect([f.w, f.h]).toEqual([100, 50]);
    expect(f.area).toBeCloseTo((Math.PI * 2500) / 2, -2);
    expect(f.areaExact).toBe(true);
  });

  it("reads shapes inside blocks, turned, scaled and drawn from behind", () => {
    const blocks = [[0, "BLOCK", 8, "0", 2, "P", 70, 0, 10, 0, 20, 0, 30, 0, 3, "P", ...L.flat(), 0, "ENDBLK", 8, "0"]];
    const f = read(dxf([[0, "INSERT", 8, "0", 2, "P", 10, 500, 20, 100, 30, 0, 41, 2, 42, 2, 50, 90]], { blocks }));
    expect(f.w).toBeCloseTo(280, 2);
    expect(f.h).toBeCloseTo(400, 2);
    expect(f.area).toBeCloseTo(L_AREA * 4, -1);
    // Extrusion 0,0,-1: x runs the other way, so this circle sits at x = 180, inside the plate.
    const back = read(dxf([line(0, 0, 200, 0), line(200, 0, 200, 50), line(200, 50, 0, 50), line(0, 50, 0, 0), [...circle(-180, 25, 5), 210, 0, 220, 0, 230, -1]]));
    expect([back.w, back.h, back.outlines]).toEqual([200, 50, 1]);
  });

  it("refuses solids and regions instead of dropping them", () => {
    expect(() => read(dxf([...L, [0, "REGION", 8, "0"]]))).toThrow(DxfReadError);
    expect(() => read(dxf([[0, "TEXT", 8, "0", 10, 0, 20, 0, 30, 0, 40, 5, 1, "hi"]]))).toThrow(/No lines/);
  });

  it("tells when the file holds several parts, or does not give its unit", () => {
    const f = read(dxf([circle(0, 0, 10), circle(100, 0, 10)], { unit: 0 }));
    expect(f).toMatchObject({ outlines: 2, unitsKnown: false, units: "mm" });
    expect(read(dxf([line(0, 0, 10, 0), line(0, 0, 10, 0), line(10, 0, 10, 5)])).cut).toBe(15); // drawn twice, cut once
  });
});

/** Points of a flat pattern relative to its box, to compare two of them. */
const holeOf = (f: FlatPattern) => {
  const m = /^M([\d.]+),([\d.]+)a([\d.]+)/.exec(f.paths.find((p) => p.includes("a"))!)!;
  return [Number(m[1]) + Number(m[3]), Number(m[2]), Number(m[3])];
};

describe("writing DXF", () => {
  it("writes a part back the same: size, area, cut length and hole position", () => {
    const f = read(dxf(L)), g = read(flatDxf(f));
    expect(g).toMatchObject({ w: 200, h: 140, pierces: 2, unitsKnown: true });
    expect(g.area).toBeCloseTo(f.area, 0);
    expect(g.cut).toBeCloseTo(f.cut, 0);
    expect(holeOf(g)).toEqual(holeOf(f));
  });

  it("puts every part where the layout has it, turned but never mirrored", () => {
    const f = read(dxf(L)), r = flatRect(300, 90);
    const flats = { a: f, b: r };
    const { sheets } = nestParts([{ key: "a", w: f.w, h: f.h, qty: 9 }, { key: "b", w: r.w, h: r.h, qty: 3 }], [{ key: "s", l: 1000, w: 480, count: Infinity, remnant: false, lotId: null }]);
    const s = sheets[0]!;
    expect(new Set(s.placements.filter((p) => p.key === "a").map((p) => p.rot)).size).toBeGreaterThan(0);
    // Force both turns, whatever the packer chose.
    const sheet = { l: 1000, w: 480, offcut: { l: 300, w: 480 }, placements: [{ key: "a", x: 10, y: 20, w: 200, h: 140, rot: 0 as const }, { key: "a", x: 300, y: 50, w: 140, h: 200, rot: 90 as const }, { key: "b", x: 500, y: 100, w: 90, h: 300, rot: 90 as const }] };
    const text = sheetDxf(sheet, flats, { a: "J-00001\r\n0\r\nEOF é", b: "J-2" });
    const doc = new DxfParser().parseSync(text) as unknown as { entities: { type: string; layer: string; center?: { x: number; y: number }; vertices?: { x: number; y: number; bulge?: number }[]; text?: string }[] };
    const cut = doc.entities.filter((e) => e.layer === "CUT");
    // Hole: 170 from the left, 30 from the bottom of the part as drawn.
    const holes = cut.filter((e) => e.type === "CIRCLE").map((e) => [Math.round(e.center!.x), Math.round(e.center!.y)]);
    expect(holes[0]).toEqual([10 + 170, 480 - 20 - 140 + 30]);
    // Turned a quarter clockwise: (x, y) goes to (y, w − x) from the box's lower-left corner.
    expect(holes[1]).toEqual([300 + 30, 480 - 50 - 200 + (200 - 170)]);
    const polys = cut.filter((e) => e.type === "POLYLINE").map((e) => e.vertices!);
    const box = (v: { x: number; y: number }[]) => [Math.min(...v.map((p) => p.x)), 480 - Math.max(...v.map((p) => p.y)), Math.max(...v.map((p) => p.x)) - Math.min(...v.map((p) => p.x)), Math.max(...v.map((p) => p.y)) - Math.min(...v.map((p) => p.y))].map((n) => +n.toFixed(2));
    expect(polys.map(box)).toEqual([[10, 20, 200, 140], [300, 50, 140, 200], [500, 100, 90, 300]]);
    // The rounded corner still bulges outwards: the area of each placed outline is the part's.
    for (const v of polys.slice(0, 2)) {
      const again = readFlat(DxfParser, flatDxf({ w: 1, h: 1, paths: [] }).replace("ENTITIES\r\n", `ENTITIES\r\n${["0", "POLYLINE", "8", "0", "66", "1", "70", "1", ...v.flatMap((p) => ["0", "VERTEX", "8", "0", "10", p.x, "20", p.y, "42", p.bulge ?? 0]), "0", "SEQEND"].join("\r\n")}\r\n`));
      expect(again.area).toBeCloseTo(L_AREA + Math.PI * 100, 0);
    }
    // A label cannot add tags of its own.
    expect(doc.entities.filter((e) => e.type === "TEXT").map((e) => e.text)).toEqual(["J-000010EOF e", "J-000010EOF e", "J-2"]);
    expect(doc.entities.filter((e) => e.layer === "SHEET")).toHaveLength(1);
    expect(doc.entities.filter((e) => e.layer === "OFFCUT")).toHaveLength(1);
  });

  it("refuses to write a sheet when a part's flat pattern changed after the layout", () => {
    const sheet = { l: 500, w: 500, placements: [{ key: "a", x: 0, y: 0, w: 90, h: 30, rot: 90 as const }] };
    expect(changedFlats([sheet], { a: flatRect(30, 90) })).toEqual([]);
    expect(changedFlats([sheet], { a: flatRect(31, 90) })).toEqual(["a"]);
    expect(() => sheetDxf(sheet, { a: null })).toThrow(/changed/);
  });
});

describe("hostile files", () => {
  const pair = (...x: (string | number)[]) => x.join("\n") + "\n";
  it("stops on blocks that multiply and on absurd angles instead of hanging", () => {
    let blocks = "";
    for (let k = 0; k < 7; k++) {
      blocks += pair(0, "BLOCK", 2, `B${k}`, 8, 0, 10, 0, 20, 0);
      for (let i = 0; i < 40; i++) blocks += k === 6 ? "" : pair(0, "INSERT", 8, 0, 2, `B${k + 1}`, 10, i, 20, 0);
      blocks += pair(0, "ENDBLK");
    }
    const bomb = pair(0, "SECTION", 2, "BLOCKS") + blocks + pair(0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, 0, 2, "B0", 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
    expect(() => readFlat(DxfParser, bomb)).toThrow(DxfReadError);
    // One heavy polyline placed many times: few entities, millions of points.
    const heavy = pair(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "H", 8, 0, 10, 0, 20, 0, 0, "LWPOLYLINE", 8, 0, 90, 5000, 70, 1) + Array.from({ length: 5000 }, (_, i) => pair(10, i, 20, i % 7)).join("") + pair(0, "ENDBLK", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, 0, 2, "H", 10, 0, 20, 0, 70, 100, 71, 100, 44, 9, 45, 9, 0, "ENDSEC", 0, "EOF");
    expect(() => readFlat(DxfParser, heavy)).toThrow(DxfReadError);
    // Rounded shapes in a block stretched in x only: each arc turns into dozens of lines.
    const stretched = (n: number, copies: number) => pair(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "R", 8, 0, 10, 0, 20, 0, 0, "LWPOLYLINE", 8, 0, 90, n, 70, 1) + Array.from({ length: n }, (_, i) => pair(10, i, 20, i % 7, 42, 1)).join("") + pair(0, "ENDBLK", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, 0, 2, "R", 10, 0, 20, 0, 41, 2, 42, 1, 70, copies, 71, 1, 44, 900, 0, "ENDSEC", 0, "EOF");
    expect(() => readFlat(DxfParser, stretched(500, 100))).toThrow(new DxfReadError("too_complex").message);
    expect(readFlat(DxfParser, stretched(4, 2)).w).toBeGreaterThan(900);
    const arc = pair(0, "SECTION", 2, "ENTITIES", 0, "ARC", 8, 0, 10, 0, 20, 0, 40, 10, 50, "1e300", 51, 0, 0, "ENDSEC", 0, "EOF");
    const t = Date.now();
    try { readFlat(DxfParser, arc); } catch (e) { expect(e).toBeInstanceOf(DxfReadError); }
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("lines drawn twice", () => {
  const curve = (a: [number, number], b: [number, number], bulge: number) => [0, "LWPOLYLINE", 8, "0", 90, 2, 70, 0, 10, a[0], 20, a[1], 42, bulge, 10, b[0], 20, b[1]];
  it("cuts the same arc once, whichever way it was drawn, and keeps the opposite arc", () => {
    // A half circle below the line, drawn both ways, closed by the half circle above.
    const f = read(dxf([curve([0, 0], [100, 0], 1), curve([100, 0], [0, 0], -1), curve([100, 0], [0, 0], 1)]));
    expect(f.w).toBeCloseTo(100, 3);
    expect(f.h).toBeCloseTo(100, 3);
    expect(f.areaExact).toBe(true);
    expect(f.cut).toBeCloseTo(Math.PI * 100, 0);
  });
});
