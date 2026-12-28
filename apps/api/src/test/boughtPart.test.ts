import { afterAll, beforeAll, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

it("sells a bought part: cost on the quote, picked by the job, ordered by the buying plan", async () => {
  const { call } = await shop(env.app);
  const part = (await call("POST", "/items", { partNumber: "PP-001", description: "Profile", type: "purchased", unitCost: 0.023, salePrice: 0.026 })).body;
  const cust = (await call("POST", "/customers", { name: "Buyer" })).body;
  // What the quote page fills in when a bought part is chosen.
  const line = { itemId: part.id, description: "PP-001 Profile", quantity: 1000, unitPriceOverride: 0.026, materials: [{ kind: "material", itemId: part.id, description: "PP-001 Profile", quantityPer: 1, unitCost: 0.023, scrapPct: 0, perLot: false }] };
  const q = (await call("POST", "/quotes", { customerId: cust.id, lines: [line] })).body;
  expect(q).toMatchObject({ totalPrice: 26, totalCost: 23 });
  const o = (await call("POST", `/quotes/${q.id}/convert`, {})).body;
  const so = (await call("GET", `/sales-orders/${o.id}`)).body;
  expect(so.lines[0].jobs).toHaveLength(1);
  const job = (await call("GET", `/jobs/${so.lines[0].jobs[0].id}`)).body;
  expect(job.materials).toEqual([expect.objectContaining({ itemId: part.id, quantityRequired: 1000, estimatedCost: 23 })]);
  const plan = (await call("GET", "/purchasing/plan")).body;
  expect(JSON.stringify(plan)).toContain("PP-001");
});
