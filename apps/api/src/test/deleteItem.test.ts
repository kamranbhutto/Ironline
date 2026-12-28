import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

it("deletes a part never used, and keeps one that was", async () => {
  const { call } = await shop(env.app);
  const make = async (n: string, over: object = {}) => (await call("POST", "/items", { partNumber: n, description: n, type: "material", unitCost: 0.026, salePrice: 0.026, ...over })).body;
  const oops = await make("OOPS");
  expect(oops.salePrice).toBe(0.026);
  const other = await shop(env.app);
  expect((await other.call("DELETE", `/items/${oops.id}`)).status).toBe(404);
  expect((await call("DELETE", `/items/${oops.id}`)).status).toBe(204);
  expect((await call("GET", `/items/${oops.id}`)).status).toBe(404);
  await make("OOPS"); // its number is free again

  const steel = await make("STEEL"), quoted = await make("QUOTED"), stocked = await make("STOCKED");
  const top = await make("TOP", { type: "manufactured", bom: [{ componentItemId: steel.id, quantityPer: 1, scrapPct: 0 }] });
  const cust = (await call("POST", "/customers", { name: "Buyer" })).body;
  expect((await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: quoted.id, description: "x", quantity: 1000, unitPriceOverride: 0.026 }] })).status).toBe(201);
  await env.db.execute(sql`insert into stock_transactions (org_id, item_id, kind, quantity) select org_id, id, 'adjust', 1 from items where id = ${stocked.id}`);
  expect((await call("DELETE", `/items/${steel.id}`)).body.error.message).toBe("This part is in the bill of material of TOP. Take it out there first.");
  expect((await call("DELETE", `/items/${quoted.id}`)).body.error.message).toMatch(/on a quote/);
  expect((await call("DELETE", `/items/${stocked.id}`)).body.error.message).toMatch(/stock history/);
  expect((await call("DELETE", `/items/${top.id}`)).status).toBe(204);
  expect((await call("DELETE", `/items/${steel.id}`)).status).toBe(204);
});
