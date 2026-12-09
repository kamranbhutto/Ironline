import { addWorkdays, daysBetween } from "@ironline/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  env = await setupApp();
});
afterAll(async () => env.close());

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe("delivery promise", () => {
  it("quote of 1000 armrests: clips bought at 30 days, then the work centers' queue", async () => {
    const { call } = await shop(env.app);
    const inj = await call("POST", "/work-centers", { code: "INJ", name: "Injection", hourlyRate: 80, capacityHoursPerDay: 8 });
    const asm = await call("POST", "/work-centers", { code: "ASM", name: "Assembly", hourlyRate: 50, capacityHoursPerDay: 8 });
    const clip = await call("POST", "/items", { partNumber: "CLS001", description: "Clips", type: "purchased", uom: "ea", unitCost: 0.34 });
    const resin = await call("POST", "/items", { partNumber: "PP-01", description: "Resin", type: "material", uom: "kg", unitCost: 2 });
    const shell = await call("POST", "/items", { partNumber: "SH-1", description: "Armrest shell", type: "manufactured", routing: [{ workCenterId: inj.body.id, runHoursPerUnit: 0.01 }], bom: [{ componentItemId: resin.body.id, quantityPer: 0.2 }] });
    const arm = await call("POST", "/items", { partNumber: "ARM-1", description: "Armrest", type: "manufactured", routing: [{ workCenterId: asm.body.id, runHoursPerUnit: 0.008 }], bom: [{ componentItemId: shell.body.id, quantityPer: 1 }, { componentItemId: clip.body.id, quantityPer: 4 }] });
    const raymon = await call("POST", "/vendors", { name: "Raymon" });
    await call("PUT", `/items/${clip.body.id}/vendors`, { vendors: [{ vendorId: raymon.body.id, isPrimary: true, leadDays: 30, unitCost: 0.34 }] });
    // Resin is in stock; no vendor is needed for it.
    await call("POST", "/inventory/receive", { itemId: resin.body.id, quantity: 500, unitCost: 2 });

    const cust = await call("POST", "/customers", { name: "Seat Co" });
    const quote = await call("POST", "/quotes", { customerId: cust.body.id, leadTimeDays: 14, lines: [{ itemId: arm.body.id, description: "Armrest", quantity: 1000 }] });
    const p = await call("GET", `/quotes/${quote.body.id}/promise`);
    expect(p.status).toBe(200);
    const clips = p.body.materials.find((m: { partNumber: string }) => m.partNumber === "CLS001");
    expect(clips).toMatchObject({ need: 4000, source: "buy", toBuy: 4000, arrival: addDays(30), vendor: "Raymon" });
    expect(p.body.materials.find((m: { partNumber: string }) => m.partNumber === "PP-01")).toMatchObject({ need: 200, source: "stock" });
    // Shell first (10 h on INJ) while clips are coming; assembly (8 h) after the clips arrive.
    const steps = p.body.lines[0].steps;
    expect(steps.map((s: { workCenterCode: string }) => s.workCenterCode)).toEqual(["INJ", "ASM"]);
    expect(steps[0].start).toBe(today());
    expect(steps[1].start >= addDays(30)).toBe(true);
    expect(p.body.shipDate > addDays(30)).toBe(true);
    expect(p.body.leadDays).toBe(daysBetween(today(), p.body.shipDate));
    expect(p.body.unchecked.noVendor).toEqual([]);

    // A purchase order for the clips due in 10 days brings the date forward.
    const po = await call("POST", "/purchase-orders", { vendorId: raymon.body.id, lines: [{ itemId: clip.body.id, quantity: 5000, unitCost: 0.34, dueDate: addDays(10) }] });
    const draft = await call("GET", `/quotes/${quote.body.id}/promise`);
    expect(draft.body.unchecked.uncertainOrders).toEqual([{ po: po.body.number, part: "CLS001", why: "draft" }]);
    await call("POST", `/purchase-orders/${po.body.id}/status`, { status: "sent" });
    const p2 = await call("GET", `/quotes/${quote.body.id}/promise`);
    expect(p2.body.materials.find((m: { partNumber: string }) => m.partNumber === "CLS001")).toMatchObject({ source: "order", readyDate: addDays(10) });
    expect(p2.body.shipDate < p.body.shipDate).toBe(true);
    expect(p2.body.unchecked.uncertainOrders).toEqual([]);

    // Won: the order line gets the calculated date, and the breakdown is kept.
    const order = await call("POST", `/quotes/${quote.body.id}/convert`, { customerPo: "PO-1" });
    expect(order.status).toBe(201);
    const so = await call("GET", `/sales-orders/${order.body.id}`);
    expect(so.body.lines[0].dueDate).toBe(p2.body.lines[0].shipDate);
  });

  it("queues behind work already on the floor", async () => {
    const { call } = await shop(env.app);
    const cnc = await call("POST", "/work-centers", { code: "CNC", name: "CNC", hourlyRate: 90, capacityHoursPerDay: 8 });
    const part = await call("POST", "/items", { partNumber: "P-1", description: "Plate", type: "manufactured", routing: [{ workCenterId: cnc.body.id, setupHours: 0, runHoursPerUnit: 1 }] });
    const cust = await call("POST", "/customers", { name: "Busy Co" });
    const first = await call("POST", "/quotes", { customerId: cust.body.id, lines: [{ itemId: part.body.id, description: "Plate", quantity: 40 }] });
    await call("POST", `/quotes/${first.body.id}/convert`, {}); // 40 h = 5 days on CNC
    const second = await call("POST", "/quotes", { customerId: cust.body.id, lines: [{ itemId: part.body.id, description: "Plate", quantity: 8 }] });
    const p = await call("GET", `/quotes/${second.body.id}/promise`);
    const step = p.body.lines[0].steps[0];
    expect(step.waitDays).toBe(5);
    expect(step.start).toBe(addWorkdays(today(), 5));
  });
});

describe("delivery promise from a quote built in the line editor", () => {
  it("uses the steps and materials copied into the quote line, including per-lot and services", async () => {
    const { call } = await shop(env.app);
    const inj = await call("POST", "/work-centers", { code: "INJ", name: "Injection", hourlyRate: 80, capacityHoursPerDay: 8 });
    const asm = await call("POST", "/work-centers", { code: "ASM", name: "Assembly", hourlyRate: 50, capacityHoursPerDay: 8 });
    const clip = await call("POST", "/items", { partNumber: "CLS001", description: "Clips", type: "purchased", uom: "ea", unitCost: 0.34 });
    const resin = await call("POST", "/items", { partNumber: "PP-01", description: "Resin", type: "material", uom: "kg", unitCost: 2 });
    const tool = await call("POST", "/items", { partNumber: "FIX-1", description: "Fixture", type: "material", uom: "ea", unitCost: 100 });
    const coat = await call("POST", "/items", { partNumber: "COAT", description: "Coating", type: "service", uom: "ea", unitCost: 1 });
    const shell = await call("POST", "/items", { partNumber: "SH-1", description: "Armrest shell", type: "manufactured", routing: [{ workCenterId: inj.body.id, runHoursPerUnit: 0.01 }], bom: [{ componentItemId: resin.body.id, quantityPer: 0.2 }] });
    const arm = await call("POST", "/items", { partNumber: "ARM-1", description: "Armrest", type: "manufactured" });
    const raymon = await call("POST", "/vendors", { name: "Raymon" });
    const coater = await call("POST", "/vendors", { name: "Coater" });
    await call("PUT", `/items/${clip.body.id}/vendors`, { vendors: [{ vendorId: raymon.body.id, isPrimary: true, leadDays: 30, unitCost: 0.34 }] });
    await call("PUT", `/items/${coat.body.id}/vendors`, { vendors: [{ vendorId: coater.body.id, isPrimary: true, leadDays: 5, unitCost: 1 }] });
    await call("POST", "/inventory/receive", { itemId: resin.body.id, quantity: 500, unitCost: 2 });
    await call("POST", "/inventory/receive", { itemId: tool.body.id, quantity: 1, unitCost: 100 });
    const cust = await call("POST", "/customers", { name: "Seat Co" });
    // What the line editor sends after choosing the part: its routing and BOM copied in.
    const quote = await call("POST", "/quotes", {
      customerId: cust.body.id,
      lines: [{
        itemId: arm.body.id, description: "ARM-1 rev A — Armrest", quantity: 1000,
        operations: [{ workCenterId: asm.body.id, description: "Assemble", setupHours: 0, runHoursPerUnit: 0.008 }],
        materials: [
          { kind: "material", itemId: shell.body.id, description: "SH-1 Armrest shell", quantityPer: 1, unitCost: 0, scrapPct: 0, perLot: false },
          { kind: "material", itemId: clip.body.id, description: "CLS001 Clips", quantityPer: 4, unitCost: 0.34, scrapPct: 5, perLot: false },
          { kind: "material", itemId: tool.body.id, description: "FIX-1 Fixture", quantityPer: 1, unitCost: 100, scrapPct: 0, perLot: true },
          { kind: "service", itemId: coat.body.id, description: "COAT Coating", quantityPer: 1, unitCost: 1, scrapPct: 0, perLot: false },
        ],
      }],
    });
    expect(quote.status).toBe(201);
    const p = await call("GET", `/quotes/${quote.body.id}/promise`);
    expect(p.status).toBe(200);
    const m = (pn: string) => p.body.materials.find((x: { partNumber: string }) => x.partNumber === pn);
    expect(m("CLS001")).toMatchObject({ need: 4200, source: "buy", arrival: addDays(30) }); // 5% scrap, as the job will
    expect(m("FIX-1")).toMatchObject({ need: 1, source: "stock" }); // per lot, not per piece
    expect(m("COAT")).toMatchObject({ source: "buy", arrival: addDays(5) });
    expect(m("PP-01")).toMatchObject({ need: 200, source: "stock" });
    expect(m("SH-1")).toBeUndefined(); // made in house, planned as a piece
    expect(p.body.lines[0].steps.map((s: { workCenterCode: string; forPiece: string | null }) => [s.workCenterCode, !!s.forPiece])).toEqual([["INJ", true], ["ASM", false]]);
    // Winning with the quoted date still works, and the job gets what the promise counted.
    const order = await call("POST", `/quotes/${quote.body.id}/convert`, { dueMode: "quoted" });
    expect(order.status).toBe(201);
    const so = await call("GET", `/sales-orders/${order.body.id}`);
    const job = await call("GET", `/jobs/${so.body.lines[0].jobs[0].id}`);
    const need = (pn: string) => job.body.materials.find((x: { description: string }) => x.description.startsWith(pn))?.quantityRequired;
    expect(need("CLS001")).toBe(4200);
    expect(need("FIX-1")).toBe(1);
  });
});
