import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  env = await setupApp();
});
afterAll(async () => env.close());

/** A moulded part using 1 ml of resin each, sold on its own order of `qty`. */
async function setup(call: Awaited<ReturnType<typeof shop>>["call"]) {
  const inj = await call("POST", "/work-centers", { code: "INJ", name: "Injection", hourlyRate: 80 });
  const resin = await call("POST", "/items", { partNumber: "RES-1", description: "Resin", type: "material", uom: "ml", unitCost: 0.1 });
  const part = await call("POST", "/items", { partNumber: "ARM-1", description: "Armrest", routing: [{ workCenterId: inj.body.id, runHoursPerUnit: 0.0005 }], bom: [{ componentItemId: resin.body.id, quantityPer: 1 }] });
  const cust = await call("POST", "/customers", { name: "Seat Co" });
  const order = async (qty: number) => {
    const q = await call("POST", "/quotes", { customerId: cust.body.id, lines: [{ itemId: part.body.id, description: "Armrest", quantity: qty }] });
    const o = await call("POST", `/quotes/${q.body.id}/convert`, {});
    const so = (await call("GET", `/sales-orders/${o.body.id}`)).body;
    const jobId = so.lines[0].jobs[0].id;
    const job = (await call("GET", `/jobs/${jobId}`)).body;
    return { soId: o.body.id, lineId: so.lines[0].id, jobId, matId: job.materials[0].id, opId: job.operations[0].id };
  };
  return { resin: resin.body, order };
}

describe("material is kept for jobs released earlier", () => {
  it("serves jobs on the floor in release order, and planned jobs after them", async () => {
    const { call } = await shop(env.app);
    const { resin, order } = await setup(call);
    await call("POST", "/inventory/receive", { itemId: resin.id, quantity: 100, unitCost: 0.1 });
    const a = await order(80);
    const b = await order(50);

    // B is released first, so it gets its 50; A, released after, can have only the other 50.
    await call("POST", `/jobs/${b.jobId}/status`, { status: "released" });
    await call("POST", `/jobs/${a.jobId}/status`, { status: "released" });
    let ja = (await call("GET", `/jobs/${a.jobId}`)).body;
    expect(ja.materials[0]).toMatchObject({ onHand: 100, reserved: 50 });
    expect(ja.materials[0].reservedFor).toMatch(/J-\d+/);
    const refused = await call("POST", `/floor/materials/${a.matId}/pick`, { quantity: 80 });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain("Only 50 ml of RES-1 free for this job: 50 of the 100 in stock is kept for jobs released earlier");
    expect((await call("GET", `/sales-orders/${a.soId}`)).body.lines[0].jobs[0].materialShort).toBe(1);
    expect((await call("GET", `/sales-orders/${b.soId}`)).body.lines[0].jobs[0].materialShort).toBe(0);
    // A may take what is free.
    expect((await call("POST", `/floor/materials/${a.matId}/pick`, { quantity: 50 })).status).toBe(200);
    // B still gets all of its 50, and the operator sees nothing kept back for it.
    expect((await call("GET", `/floor/operations/${b.opId}`)).body.materials[0].reserved).toBe(0);
    expect((await call("POST", `/floor/materials/${b.matId}/pick`, { quantity: 50 })).status).toBe(200);

    // A planned job waits behind every job on the floor: A still has 30 to pick.
    await call("POST", "/inventory/receive", { itemId: resin.id, quantity: 40, unitCost: 0.1 });
    const c = await order(20);
    expect((await call("GET", `/jobs/${c.jobId}`)).body.materials[0]).toMatchObject({ onHand: 40, reserved: 30 });
    // Back to planned gives up the place in the queue.
    await call("POST", `/jobs/${a.jobId}/status`, { status: "planned" });
    expect((await call("GET", `/jobs/${c.jobId}`)).body.materials[0].reserved).toBe(0);
  });
});

describe("parts missing after scrap", () => {
  it("keeps the order in production until the missing parts are made on a new job", async () => {
    const { call } = await shop(env.app);
    const { resin, order } = await setup(call);
    await call("POST", "/inventory/receive", { itemId: resin.id, quantity: 1000, unitCost: 0.1 });
    const o = await order(300);
    // Only one job per line while it covers the order.
    expect((await call("POST", `/sales-order-lines/${o.lineId}/jobs`)).status).toBe(409);
    await call("POST", `/jobs/${o.jobId}/status`, { status: "released" });
    await call("POST", `/floor/materials/${o.matId}/pick`, { quantity: 300 });
    await call("POST", `/floor/operations/${o.opId}/complete`, { quantityGood: 280, quantityScrap: 20 });

    let so = (await call("GET", `/sales-orders/${o.soId}`)).body;
    expect(so.status).toBe("in_production");
    expect(so.lines[0]).toMatchObject({ made: 280, readyToShip: 280, missing: 20 });
    // The 280 made can go now.
    expect((await call("POST", `/sales-orders/${o.soId}/ship`, { lines: [{ lineId: o.lineId, quantity: 280 }] })).status).toBe(200);

    // Make the 20 missing on a new job.
    const remake = await call("POST", `/sales-order-lines/${o.lineId}/jobs`);
    expect(remake.status).toBe(201);
    expect(remake.body.quantity).toBe(20);
    so = (await call("GET", `/sales-orders/${o.soId}`)).body;
    expect(so.lines[0].missing).toBe(0);
    expect(so.lines[0].jobs).toHaveLength(2);
    expect((await call("POST", `/sales-order-lines/${o.lineId}/jobs`)).status).toBe(409);
    const job2 = (await call("GET", `/jobs/${remake.body.id}`)).body;
    expect(job2.materials[0].quantityRequired).toBe(20);
    await call("POST", `/jobs/${job2.id}/status`, { status: "released" });
    await call("POST", `/floor/materials/${job2.materials[0].id}/pick`, { quantity: 20 });
    await call("POST", `/floor/operations/${job2.operations[0].id}/complete`, { quantityGood: 20 });

    so = (await call("GET", `/sales-orders/${o.soId}`)).body;
    expect(so.status).toBe("ready");
    expect(so.lines[0]).toMatchObject({ made: 300, readyToShip: 20, missing: 0 });
    so = (await call("POST", `/sales-orders/${o.soId}/ship`, { lines: [{ lineId: o.lineId, quantity: 20 }] })).body;
    expect(so.status).toBe("shipped");
  });
  it("a cancelled order takes no new or released jobs", async () => {
    const { call } = await shop(env.app);
    const wc = await call("POST", "/work-centers", { code: "SAW", name: "Saw", hourlyRate: 60 });
    const part = await call("POST", "/items", { partNumber: "CX-1", description: "Cut", routing: [{ workCenterId: wc.body.id, runHoursPerUnit: 0.1 }] });
    const cust = await call("POST", "/customers", { name: "Gone Co" });
    const q = await call("POST", "/quotes", { customerId: cust.body.id, lines: [{ itemId: part.body.id, description: "Cut", quantity: 5 }] });
    const o = await call("POST", `/quotes/${q.body.id}/convert`, { createJobs: false });
    const so = await call("GET", `/sales-orders/${o.body.id}`);
    expect((await call("POST", `/sales-orders/${o.body.id}/status`, { status: "cancelled" })).status).toBe(200);
    const r = await call("POST", `/sales-order-lines/${so.body.lines[0].id}/jobs`);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toContain("no longer open");
  });
});

it("skips a customer code someone typed by hand when numbering the next customer", async () => {
  const { call } = await shop(env.app);
  expect((await call("POST", "/customers", { name: "First" })).body.code).toBe("C-00001");
  await call("POST", "/customers", { name: "Typed", code: "C-00002" });
  await call("POST", "/customers", { name: "Typed too", code: "C-00003" });
  expect((await call("POST", "/customers", { name: "Next" })).body.code).toBe("C-00004");
  expect((await call("POST", "/customers", { name: "Again", code: "C-00002" })).status).toBe(409);
});
