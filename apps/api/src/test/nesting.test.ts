import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  env = await setupApp();
});
afterAll(async () => env.close());

/** A 400 × 300 mm plate with a 40 mm hole, drawn in mm. */
const DXF = [
  "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
  "0", "SECTION", "2", "ENTITIES",
  "0", "LWPOLYLINE", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "400", "20", "0", "10", "400", "20", "300", "10", "0", "20", "300",
  "0", "CIRCLE", "8", "0", "10", "200", "20", "150", "40", "20",
  "0", "ENDSEC", "0", "EOF", "",
].join("\n");

async function setup(env2: Awaited<ReturnType<typeof shop>>) {
  const { call, upload } = env2;
  const laser = (await call("POST", "/work-centers", { code: "LAS", name: "Laser", hourlyRate: 120 })).body;
  const bend = (await call("POST", "/work-centers", { code: "BND", name: "Press brake", hourlyRate: 60 })).body;
  const sheet = (await call("POST", "/items", { partNumber: "S235-3", description: "Steel sheet 3 mm", type: "material", uom: "sheet", unitCost: 100 })).body;
  const mk = (pn: string, per: number) =>
    call("POST", "/items", {
      partNumber: pn, description: pn,
      routing: [{ workCenterId: laser.id, setupHours: 0.5, runHoursPerUnit: 0.01 }, { workCenterId: bend.id, runHoursPerUnit: 0.02 }],
      bom: [{ componentItemId: sheet.id, quantityPer: per, scrapPct: 10 }],
    });
  const plate = (await mk("PLT-1", 0.1)).body;
  const panel = (await mk("PNL-1", 0.2)).body;
  const cust = (await call("POST", "/customers", { name: "Frames Co" })).body;
  const order = async (itemId: string, qty: number) => {
    const q = await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId, description: "x", quantity: qty }] });
    const o = await call("POST", `/quotes/${q.body.id}/convert`, {});
    const so = (await call("GET", `/sales-orders/${o.body.id}`)).body;
    return (await call("GET", `/jobs/${so.lines[0].jobs[0].id}`)).body;
  };
  return { call, upload, laser, sheet, plate, panel, order };
}

describe("nesting", () => {
  it("reads a part's DXF, plans sheets from stock, and cutting books stock, remnant, parts and time", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;

    // A material without a sheet size cannot be nested yet.
    const a = await s.order(s.plate.id, 10);
    const b = await s.order(s.panel.id, 2);
    const body = { itemId: s.sheet.id, workCenterId: s.laser.id, lines: [{ jobId: a.id, quantity: 10 }, { jobId: b.id, quantity: 2 }] };
    expect((await call("POST", "/nests/preview", body)).body.error.message).toContain("Set the full sheet size of S235-3");
    expect((await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 1500, sheetW: 3000, thickness: 3 })).body).toMatchObject({ sheetL: 3000, sheetW: 1500 });

    // Parts need a flat pattern: one from its DXF, one a plain blank.
    expect((await call("POST", "/nests/preview", body)).body.error.message).toContain("PLT-1 has no flat pattern yet");
    const up = await s.upload("item", s.plate.id, "plate.dxf", DXF);
    const flat = (await call("PUT", `/items/${s.plate.id}/flat`, { source: "dxf", attachmentId: up.body.id })).body.flat;
    expect(flat).toMatchObject({ w: 400, h: 300, units: "mm", pierces: 2, areaExact: true });
    expect(flat.area).toBeCloseTo(120000 - Math.PI * 400, 0);
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 1000, h: 500 });

    // Parts per sheet for quoting.
    const usage = (await call("GET", `/items/${s.plate.id}/sheet-usage`)).body;
    expect(usage[0]).toMatchObject({ partNumber: "S235-3", bomPerPart: 0.11 });
    expect(usage[0].perSheet).toBe(28); // 7 along × 4 across with a 5 mm gap and 10 mm margin

    // Waiting to be nested: both jobs, on the laser (their first step).
    const groups = (await call("GET", "/nests/candidates")).body.groups;
    expect(groups).toEqual([expect.objectContaining({ partNumber: "S235-3", workCenterCode: "LAS", jobs: 2, parts: 12, noFlat: 0 })]);

    // One sheet in stock: everything fits on it, with an off-cut left at the end.
    await call("POST", "/inventory/receive", { itemId: s.sheet.id, quantity: 1, unitCost: 90 });
    const prev = (await call("POST", "/nests/preview", body)).body;
    expect(prev.summary).toMatchObject({ sheets: 1, fromStock: 1, toBuy: 0, parts: 12 });
    expect(prev.summary.offcuts).toHaveLength(1);
    expect(prev.summary.hours).toBeCloseTo(0.5 + 12 * 0.01, 4);
    const used = prev.lines.reduce((x: number, l: { sheetQty: number }) => x + l.sheetQty, 0);
    expect(used).toBeCloseTo(1 - (prev.summary.offcuts[0].l * 1500) / (3000 * 1500), 3);

    const nest = (await call("POST", "/nests", body)).body;
    expect(nest.number).toMatch(/^N-\d{5}$/);
    // The job's material now says what the nest takes, not the bill-of-material guess (10 × 0.11).
    const ja = (await call("GET", `/jobs/${a.id}`)).body;
    const lineA = prev.lines.find((l: { jobId: string }) => l.jobId === a.id);
    expect(ja.materials[0].quantityRequired).toBeCloseTo(lineA.sheetQty, 3);
    // Its parts are not offered again, and the same sheet is not planned twice.
    expect((await call("GET", `/nests/candidates?itemId=${s.sheet.id}&workCenterId=${s.laser.id}`)).body.jobs).toEqual([]);

    // Guards: no picking the sheet by hand, no counting at the cut step, no cancelling the job.
    expect((await call("POST", `/floor/materials/${ja.materials[0].id}/pick`, { quantity: 0.1 })).status).toBe(409);
    expect((await call("POST", `/jobs/${a.id}/status`, { status: "cancelled" })).body.error.message).toContain(nest.number);
    // Cutting needs the jobs released.
    expect((await call("POST", `/nests/${nest.id}/cut`, {})).body.error.message).toContain("Release");
    await call("POST", `/jobs/${a.id}/status`, { status: "released" });
    await call("POST", `/jobs/${b.id}/status`, { status: "released" });
    expect((await call("POST", `/floor/operations/${ja.operations[0].id}/complete`, { quantityGood: 10, quantityScrap: 0 })).status).toBe(409);

    const cut = await call("POST", `/nests/${nest.id}/cut`, {});
    expect(cut.status).toBe(200);
    expect(cut.body.remnants).toHaveLength(1);
    expect((await call("POST", `/nests/${nest.id}/cut`, {})).status).toBe(409);

    // Stock: the sheet is gone, the off-cut is a remnant lot of the same material with its size.
    const stock = (await call("GET", `/inventory/items/${s.sheet.id}`)).body;
    const live = stock.lots.filter((l: { quantity: number }) => l.quantity > 0);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ remnant: true, lotNumber: cut.body.remnants[0], unitCost: 90 });
    expect(live[0].quantity).toBeCloseTo(1 - used, 3);

    // Jobs: parts counted good at the laser, the step done, the next one ready, sheet and time booked.
    const after = (await call("GET", `/jobs/${a.id}`)).body;
    expect(after.operations[0]).toMatchObject({ status: "done", quantityGood: 10 });
    expect(after.operations[1].status).toBe("ready");
    expect(after.materials[0].quantityIssued).toBeCloseTo(lineA.sheetQty, 3);
    expect(after.materials[0].issuedCost).toBeCloseTo(lineA.sheetQty * 90, 2);
    expect(after.operations[0].actualHours).toBeCloseTo(lineA.hours, 3);
    const n = (await call("GET", `/nests/${nest.id}`)).body;
    expect(n).toMatchObject({ status: "cut", sheets: 1 });
    expect(n.layout[0].remnantLot).toBe(cut.body.remnants[0]);
    expect(n.log.map((e: { action: string }) => e.action)).toEqual(["cut", "created"]);
  });

  it("plans sheets still to buy, refuses to cut without them, and cancelling gives the estimate back", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;
    await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 3000, sheetW: 1500 });
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 1400, h: 1400 });
    const j = await s.order(s.panel.id, 3);
    const body = { itemId: s.sheet.id, workCenterId: s.laser.id, lines: [{ jobId: j.id, quantity: 3 }] };
    const prev = (await call("POST", "/nests/preview", body)).body;
    expect(prev.summary).toMatchObject({ sheets: 2, toBuy: 2, fromStock: 0 });
    // More than the job has left is refused.
    expect((await call("POST", "/nests/preview", { ...body, lines: [{ jobId: j.id, quantity: 4 }] })).status).toBe(409);

    const nest = (await call("POST", "/nests", body)).body;
    // The buying plan sees the sheets: two whole sheets to buy (the off-cut only exists once cut).
    expect((await call("GET", `/jobs/${j.id}`)).body.materials[0].quantityRequired).toBeCloseTo(2, 3);
    await call("POST", `/jobs/${j.id}/status`, { status: "released" });
    expect((await call("POST", `/nests/${nest.id}/cut`, {})).body.error.message).toContain("2 sheet(s) of S235-3 for this nest are not in stock");

    // Once the sheets arrive it cuts; the job then needs exactly what was issued (the off-cut of
    // the second sheet went back to stock, so the buying plan sees no false demand).
    await call("POST", "/inventory/receive", { itemId: s.sheet.id, quantity: 2, unitCost: 100 });
    expect((await call("POST", `/nests/${nest.id}/cut`, {})).status).toBe(200);
    const m = (await call("GET", `/jobs/${j.id}`)).body.materials[0];
    expect(m.quantityIssued).toBeCloseTo(prev.lines[0].sheetQty, 3);
    expect(m.quantityRequired).toBeCloseTo(m.quantityIssued, 4);
    expect((await call("POST", `/nests/${nest.id}/cancel`)).status).toBe(409);
  });

  it("a job nested in two goes needs exactly what both nests issued", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;
    await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 3000, sheetW: 1500 });
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 600, h: 400 });
    await call("POST", "/inventory/receive", { itemId: s.sheet.id, quantity: 5, unitCost: 100 });
    const j = await s.order(s.panel.id, 10);
    await call("POST", `/jobs/${j.id}/status`, { status: "released" });
    const plan = (qty: number) => ({ itemId: s.sheet.id, workCenterId: s.laser.id, keepOffcuts: false, lines: [{ jobId: j.id, quantity: qty }] });
    // The second nest's estimate is still the bill of material (0.2 × 1.1 per part), not what the first nest changed.
    const first = (await call("POST", "/nests", plan(4))).body;
    expect((await call("POST", "/nests/preview", plan(6))).body.lines[0].estimateQty).toBeCloseTo(6 * 0.22, 4);
    expect((await call("POST", `/nests/${first.id}/cut`, {})).status).toBe(200);
    expect((await call("POST", "/nests/preview", plan(6))).body.lines[0].estimateQty).toBeCloseTo(6 * 0.22, 4);
    const second = (await call("POST", "/nests", plan(6))).body;
    expect((await call("POST", `/nests/${second.id}/cut`, {})).status).toBe(200);
    const m = (await call("GET", `/jobs/${j.id}`)).body.materials[0];
    expect(m.quantityIssued).toBeCloseTo(2, 4); // one whole sheet per nest, off-cuts not kept
    expect(m.quantityRequired).toBeCloseTo(m.quantityIssued, 4);
    const op = (await call("GET", `/jobs/${j.id}`)).body.operations[0];
    expect(op).toMatchObject({ status: "done", quantityGood: 10 });
  });

  it("cutting waits until the cut step is ready", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;
    await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 3000, sheetW: 1500 });
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 600, h: 400 });
    await call("POST", "/inventory/receive", { itemId: s.sheet.id, quantity: 1, unitCost: 100 });
    // A part cut on the laser after a press-brake step: the laser step is still pending.
    const bend = (await call("GET", "/work-centers")).body.find((w: { code: string }) => w.code === "BND");
    const odd = (await call("POST", "/items", { partNumber: "ODD-1", description: "odd", routing: [{ workCenterId: bend.id, runHoursPerUnit: 0.01 }, { workCenterId: s.laser.id, runHoursPerUnit: 0.01 }], bom: [{ componentItemId: s.sheet.id, quantityPer: 0.1 }] })).body;
    await call("PUT", `/items/${odd.id}/flat`, { source: "rect", w: 300, h: 200 });
    const j = await s.order(odd.id, 2);
    await call("POST", `/jobs/${j.id}/status`, { status: "released" });
    const nest = (await call("POST", "/nests", { itemId: s.sheet.id, workCenterId: s.laser.id, lines: [{ jobId: j.id, quantity: 2 }] })).body;
    expect((await call("POST", `/nests/${nest.id}/cut`, {})).body.error.message).toContain("is not ready yet");
  });

  it("cancelling a planned nest gives the parts and the material estimate back", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;
    await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 3000, sheetW: 1500 });
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 600, h: 400 });
    const j = await s.order(s.panel.id, 8);
    const before = j.materials[0].quantityRequired;
    const nest = (await call("POST", "/nests", { itemId: s.sheet.id, workCenterId: s.laser.id, lines: [{ jobId: j.id, quantity: 5 }] })).body;
    // Three parts are still free to nest elsewhere.
    expect((await call("GET", `/nests/candidates?itemId=${s.sheet.id}&workCenterId=${s.laser.id}`)).body.jobs[0].remaining).toBe(3);
    expect((await call("POST", `/nests/${nest.id}/cancel`)).status).toBe(200);
    expect((await call("GET", `/jobs/${j.id}`)).body.materials[0].quantityRequired).toBeCloseTo(before, 4);
    expect((await call("GET", `/nests/candidates?itemId=${s.sheet.id}&workCenterId=${s.laser.id}`)).body.jobs[0].remaining).toBe(8);
    expect((await call("POST", `/nests/${nest.id}/cancel`)).status).toBe(409);
  });

  it("refuses units that are not sheets or an area, and parts too big for the sheet", async () => {
    const s = await setup(await shop(env.app));
    const { call } = s;
    const kg = (await call("POST", "/items", { partNumber: "AL-KG", description: "Aluminium by weight", type: "material", uom: "kg" })).body;
    await call("PUT", `/items/${kg.id}/sheet`, { sheetL: 2000, sheetW: 1000 });
    const j = await s.order(s.panel.id, 1);
    const r = await call("POST", "/nests/preview", { itemId: kg.id, workCenterId: s.laser.id, lines: [{ jobId: j.id, quantity: 1 }] });
    expect(r.body.error.message).toContain("stocked in kg");
    await call("PUT", `/items/${s.sheet.id}/sheet`, { sheetL: 3000, sheetW: 1500 });
    await call("PUT", `/items/${s.panel.id}/flat`, { source: "rect", w: 3500, h: 200 });
    const big = await call("POST", "/nests/preview", { itemId: s.sheet.id, workCenterId: s.laser.id, lines: [{ jobId: j.id, quantity: 1 }] });
    expect(big.body.error.message).toContain("does not fit on a 3000 × 1500 mm sheet");
  });
});
