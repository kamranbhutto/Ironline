import { afterAll, beforeAll, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

it("deletes a work center nobody uses, and keeps one that is used", async () => {
  const { call } = await shop(env.app);
  const make = async (code: string) => (await call("POST", "/work-centers", { code, name: code, hourlyRate: 60 })).body;
  const oops = await make("OOPS"), print = await make("PRINT"), quoted = await make("QUOTED");
  const other = await shop(env.app);
  expect((await other.call("DELETE", `/work-centers/${oops.id}`)).status).toBe(404);
  expect((await call("DELETE", `/work-centers/${oops.id}`)).status).toBe(204);
  expect((await call("GET", "/work-centers")).body.map((w: { code: string }) => w.code)).not.toContain("OOPS");
  await make("OOPS"); // its code is free again

  const label = (await call("POST", "/items", { partNumber: "LB-1", description: "Label", routing: [{ workCenterId: print.id, runHoursPerUnit: 0.01 }] })).body;
  expect((await call("DELETE", `/work-centers/${print.id}`)).body.error.message).toBe("This work center is in the operations of: LB-1. Take it out there first.");
  expect((await call("DELETE", `/items/${label.id}`)).status).toBe(204);
  expect((await call("DELETE", `/work-centers/${print.id}`)).status).toBe(204);

  const part = (await call("POST", "/items", { partNumber: "Q-1", description: "Quoted", routing: [{ workCenterId: quoted.id, runHoursPerUnit: 0.01 }] })).body;
  const cust = (await call("POST", "/customers", { name: "Buyer" })).body;
  const q = await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: part.id, description: "x", quantity: 1, operations: [{ workCenterId: quoted.id, setupHours: 0, runHoursPerUnit: 0.01, rate: 60 }] }] });
  expect(q.status).toBe(201);
  expect((await call("DELETE", `/work-centers/${quoted.id}`)).body.error.message).toMatch(/on a quote/);
  await call("POST", `/quotes/${q.body.id}/convert`, {});
  expect((await call("DELETE", `/work-centers/${quoted.id}`)).status).toBe(409);
});
