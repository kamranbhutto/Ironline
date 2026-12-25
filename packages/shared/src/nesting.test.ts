import { describe, expect, it } from "vitest";
import { flatFromDxf, flatRect } from "./dxf.ts";
import {areaToQty, lineSheetArea, nestParts, nestableUnit, parseSheetSize, type NestStock} from "./nesting.ts";

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

describe("flat pattern from a DXF", () => {
  it("reads size, net area, cut length and pierces of a plate with a hole", () => {
    const f = flatFromDxf({
      header: { $INSUNITS: 4 },
      entities: [
        { type: "LWPOLYLINE", shape: true, vertices: sq(10, 20, 100) },
        { type: "CIRCLE", center: { x: 60, y: 70 }, radius: 10 },
      ],
    });
    expect(f.units).toBe("mm");
    expect([f.w, f.h]).toEqual([100, 100]);
    expect(f.area).toBeCloseTo(10000 - Math.PI * 100, 0);
    expect(f.areaExact).toBe(true);
    expect(f.cut).toBeCloseTo(400 + 2 * Math.PI * 10, 0);
    expect(f.pierces).toBe(2);
    expect(f.paths[0]).toMatch(/^M0,100L100,100/); // shifted to the corner, y down
  });

  it("scales inch drawings to mm", () => {
    const f = flatFromDxf({ header: { $INSUNITS: 1 }, entities: [{ type: "LWPOLYLINE", shape: true, vertices: sq(0, 0, 2) }] });
    expect(f.units).toBe("in");
    expect(f.w).toBeCloseTo(50.8, 3);
    expect(f.area).toBeCloseTo(50.8 * 50.8, 0);
  });

  it("counts a bulge as its arc: a 100 × 50 slot with round ends", () => {
    // Straight sides 50 long, ends are half circles of radius 25 (bulge 1).
    const f = flatFromDxf({
      entities: [{ type: "LWPOLYLINE", shape: true, vertices: [{ x: 25, y: 0 }, { x: 75, y: 0, bulge: 1 }, { x: 75, y: 50 }, { x: 25, y: 50, bulge: 1 }] }],
    });
    expect(f.w).toBeCloseTo(100, 3);
    expect(f.h).toBeCloseTo(50, 3);
    expect(f.area).toBeCloseTo(50 * 50 + Math.PI * 25 * 25, 0);
    expect(f.cut).toBeCloseTo(100 + 2 * Math.PI * 25, 0);
  });

  it("falls back to the bounding box when the outline is loose lines", () => {
    const f = flatFromDxf({ entities: [{ type: "LINE", vertices: [{ x: 0, y: 0 }, { x: 80, y: 0 }] }, { type: "LINE", vertices: [{ x: 80, y: 0 }, { x: 80, y: 30 }] }] });
    expect(f.areaExact).toBe(false);
    expect(f.area).toBe(80 * 30);
  });

  it("refuses an empty drawing", () => {
    expect(() => flatFromDxf({ entities: [] })).toThrow(/No lines/);
  });
});

describe("units and sizes", () => {
  it("turns an area into the material's unit", () => {
    expect(areaToQty(92903.04, "sqft", 0)).toBeCloseTo(1);
    expect(areaToQty(1.5e6, "m2", 0)).toBeCloseTo(1.5);
    expect(areaToQty(1250 * 2500, "sheet", 1250 * 2500 * 2)).toBeCloseTo(0.5);
    expect(areaToQty(1, "kg", 1)).toBeNull();
  });
  it("reads sheet sizes typed on lots", () => {
    expect(parseSheetSize("1250 x 2500")).toEqual([2500, 1250]);
    expect(parseSheetSize("48×96 in")).toEqual([96 * 25.4, 48 * 25.4]);
    expect(parseSheetSize("36 in")).toBeNull();
  });
});

describe("nesting", () => {
  const full: NestStock = { key: "full", l: 3000, w: 1500, count: Infinity, remnant: false, lotId: null };

  it("packs rectangles from the left and keeps the right end as an off-cut", () => {
    // 10 blanks 400 × 300 with a 10 gap and 10 margin: 4 fit across 1500, 3 columns use ~1250.
    const r = nestParts([{ key: "a", w: 400, h: 300, qty: 10 }], [full], { gap: 10, margin: 10 });
    expect(r.sheets).toHaveLength(1);
    const s = r.sheets[0]!;
    expect(s.placements).toHaveLength(10);
    expect(s.usedL).toBeLessThan(1300);
    expect(s.offcut).not.toBeNull();
    expect(s.offcut!.l).toBeGreaterThan(1700);
    // Nothing overlaps and everything stays inside the margins.
    for (const [i, a] of s.placements.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(10);
      expect(a.y).toBeGreaterThanOrEqual(10);
      expect(a.x + a.w).toBeLessThanOrEqual(2990);
      expect(a.y + a.h).toBeLessThanOrEqual(1490);
      for (const b of s.placements.slice(i + 1)) {
        const apart = a.x + a.w + 10 <= b.x + 1e-6 || b.x + b.w + 10 <= a.x + 1e-6 || a.y + a.h + 10 <= b.y + 1e-6 || b.y + b.h + 10 <= a.y + 1e-6;
        expect(apart).toBe(true);
      }
    }
  });

  it("uses remnants first, then stock, then sheets to buy", () => {
    const stock: NestStock[] = [
      { key: "rem", l: 1000, w: 1500, count: 1, remnant: true, lotId: "L-rem" },
      { key: "lot", l: 3000, w: 1500, count: 1, remnant: false, lotId: "L-1" },
      full,
    ];
    const r = nestParts([{ key: "a", w: 900, h: 700, qty: 9 }], stock, { gap: 5, margin: 10 });
    expect(r.sheets.map((s) => s.lotId)).toEqual(["L-rem", "L-1", null]);
    expect(r.sheets.reduce((a, s) => a + s.placements.length, 0)).toBe(9);
  });

  it("turns parts to fit and reports parts too big for any sheet", () => {
    const r = nestParts([{ key: "long", w: 200, h: 2800, qty: 1 }, { key: "huge", w: 4000, h: 2000, qty: 1 }], [full]);
    expect(r.tooBig).toEqual(["huge"]);
    expect(r.sheets[0]!.placements[0]!.rot).toBe(90);
  });

  it("lists what did not fit when stock runs out", () => {
    const r = nestParts([{ key: "a", w: 1400, h: 1400, qty: 3 }], [{ ...full, count: 1 }]);
    expect(r.sheets).toHaveLength(1);
    expect(r.unplaced).toEqual([{ key: "a", qty: 1 }]);
  });

  it("shares each sheet's used area between lines by their parts' area", () => {
    const r = nestParts([{ key: "a", w: 500, h: 500, qty: 2 }, { key: "b", w: 1000, h: 500, qty: 1 }], [full], { minOffcut: 300 });
    const share = lineSheetArea(r.sheets);
    const s = r.sheets[0]!;
    const used = s.l * s.w - (s.offcut ? s.offcut.l * s.offcut.w : 0);
    expect(share.get("a")! + share.get("b")!).toBeCloseTo(used, 3);
    expect(share.get("a")!).toBeCloseTo(share.get("b")!, 3);
    // Without keeping the off-cut, the whole sheet is charged.
    const all = lineSheetArea(r.sheets, false);
    expect(all.get("a")! + all.get("b")!).toBeCloseTo(3000 * 1500, 3);
  });

  it("refuses more pieces than one nest may hold, and parts under 1 mm", () => {
    expect(() => nestParts([{ key: "a", w: 10, h: 10, qty: 1e8 }], [full])).toThrow(/At most/);
    expect(() => nestParts([{ key: "a", w: 0.001, h: 10, qty: 5 }], [full])).toThrow(/1 mm/);
  });

  it("a rectangle blank is its own flat pattern", () => {
    expect(flatRect(200, 100)).toMatchObject({ w: 200, h: 100, area: 20000, cut: 600, pierces: 1 });
  });
});

describe("sheet units", () => {
  it("reads the units people type, in English and French", () => {
    for (const u of ["sheet", "Tôle", "tôles", "sq ft", "Sq. ft", "sqft", "m²", "m2"]) expect(nestableUnit(u), u).toBe(true);
    for (const u of ["kg", "m", "l"]) expect(nestableUnit(u), u).toBe(false);
    expect(areaToQty(92903.04, "sq ft", 1e6)).toBeCloseTo(1, 6);
  });
});
