import { describe, expect, it } from "vitest";
import { addWorkdays, promiseMaterial, scheduleJobs, workdaysBetween } from "./promise.ts";

// 2026-12-07 is a Monday.
const MON = "2026-12-07";

describe("working days", () => {
  it("skips weekends", () => {
    expect(addWorkdays(MON, 4)).toBe("2026-12-11"); // Friday
    expect(addWorkdays(MON, 5)).toBe("2026-12-14"); // next Monday
    expect(addWorkdays(MON, 0.2)).toBe("2026-12-08"); // part of a day ends tomorrow
    expect(addWorkdays(MON, 0)).toBe(MON);
    expect(workdaysBetween(MON, "2026-12-14")).toBe(5);
    expect(workdaysBetween("2026-12-14", MON)).toBe(0);
    // Material that lands on a Saturday or Sunday is used from Monday, not from the Friday before.
    expect(workdaysBetween(MON, "2026-12-12")).toBe(5);
    expect(workdaysBetween(MON, "2026-12-13")).toBe(5);
  });
});

describe("material promise", () => {
  const base = { onHand: 0, committed: 0, incoming: [], leadDays: 30, vendor: "Raymon", minOrder: null };
  it("uses free stock first, after what open jobs need", () => {
    expect(promiseMaterial(MON, 100, { ...base, onHand: 500, committed: 300 })).toMatchObject({ free: 200, source: "stock", readyDate: MON, toBuy: 0 });
    expect(promiseMaterial(MON, 100, { ...base, onHand: 500, committed: 450 }).source).toBe("buy");
  });
  it("waits for open purchase orders, earliest first", () => {
    const r = promiseMaterial(MON, 1000, { ...base, onHand: 200, incoming: [{ date: "2027-01-08", quantity: 5000, label: "PO-2" }, { date: "2026-12-20", quantity: 500, label: "PO-1" }] });
    expect(r.source).toBe("order");
    expect(r.readyDate).toBe("2027-01-08");
    expect(r.fromOrders.map((x) => x.label)).toEqual(["PO-1", "PO-2"]);
  });
  it("buys what is still missing, after the vendor's lead time, at least the minimum", () => {
    const r = promiseMaterial(MON, 4080, { ...base, minOrder: 10000 });
    expect(r).toMatchObject({ source: "buy", toBuy: 10000, arrival: "2027-01-06", readyDate: "2027-01-06" });
  });
  it("says so when no vendor lead time is known", () => {
    expect(promiseMaterial(MON, 10, { ...base, leadDays: null })).toMatchObject({ source: "unknown", toBuy: 10, arrival: null });
  });
});

describe("capacity", () => {
  const centers = new Map([
    ["INJ", { capacity: 8, backlogHours: 16 }], // busy for 2 days
    ["ASM", { capacity: 8, backlogHours: 0 }],
  ]);
  it("queues each step behind the work center's backlog and the material", () => {
    const r = scheduleJobs(MON, [{ key: "L1", materialReady: MON, pieces: [], ops: [{ workCenterId: "INJ", hours: 8 }, { workCenterId: "ASM", hours: 4 }] }], centers);
    expect(r.steps[0]).toMatchObject({ start: "2026-12-09", end: "2026-12-10", waitDays: 2 });
    expect(r.steps[1]!.start).toBe("2026-12-10");
    // Ends 3.5 working days out → Friday, plus one day to inspect and pack → Monday.
    expect(r.jobs[0]!.shipDate).toBe("2026-12-14");
  });
  it("starts after the material arrives, and makes pieces before the assembly", () => {
    const r = scheduleJobs(MON, [
      { key: "ASM", materialReady: MON, ops: [{ workCenterId: "ASM", hours: 8 }], pieces: [{ key: "P1", materialReady: "2026-12-14", pieces: [], ops: [{ workCenterId: "INJ", hours: 8 }] }] },
    ], centers);
    expect(r.steps.map((s) => s.jobKey)).toEqual(["P1", "ASM"]);
    expect(r.steps[0]!.start).toBe("2026-12-14"); // material on Monday next week
    expect(r.steps[1]!.start).toBe("2026-12-15");
  });
  it("lets two lines share a work center one after the other", () => {
    const one = { materialReady: MON, pieces: [], ops: [{ workCenterId: "ASM", hours: 8 }] };
    const r = scheduleJobs(MON, [{ key: "A", ...one }, { key: "B", ...one }], centers);
    expect(r.steps[1]!.start).toBe("2026-12-08");
    expect(r.steps[1]!.waitDays).toBe(1);
  });
});
