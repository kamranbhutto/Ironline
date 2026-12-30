import { afterAll, beforeAll, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

it("finds things whatever the dashes, accents, capitals or word order", async () => {
  const { call } = await shop(env.app);
  const wc = (await call("POST", "/work-centers", { code: "SEW-001", name: "Sew Fabric", hourlyRate: 60 })).body;
  const part = (await call("POST", "/items", { partNumber: "LB-001", description: "Étiquette label 50x20", routing: [{ workCenterId: wc.id, runHoursPerUnit: 0.01 }] })).body;
  await call("POST", "/items", { partNumber: "A-LB-001", description: "Other" });
  await call("POST", "/items", { partNumber: "PP-002", description: "100% cotton_x", type: "material", unitCost: 2 });
  expect((await call("POST", "/vendors", { name: "Papeterie Générale" })).status).toBe(201);
  const cust = (await call("POST", "/customers", { name: "Société Buyer" })).body;
  const q = (await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: part.id, description: "Line", quantity: 3 }] })).body;
  await call("POST", `/quotes/${q.id}/convert`, {});
  const find = async (t: string, as = call) => (await as("GET", `/search?q=${encodeURIComponent(t)}`)).body.map((h: { kind: string; title: string }) => `${h.kind} ${h.title}`) as string[];

  for (const t of ["LB-001", "lb001", "lb 001"]) expect((await find(t))[0], t).toBe("item LB-001 rev A");
  for (const t of ["001 LB", "etiquette", "ÉTIQUETTE", "label lb", "50x20"]) expect(await find(t), t).toContain("item LB-001 rev A");
  expect((await find("lb001")).some((h) => h.startsWith("job "))).toBe(true); // a job by its part number
  expect(await find("societe")).toEqual(expect.arrayContaining(["customer Société Buyer", `quote ${q.number}`]));
  expect(await find("generale")).toEqual(["vendor Papeterie Générale"]);
  expect(await find("sew001")).toEqual(["work_center SEW-001"]);
  expect(await find("100%")).toEqual(["item PP-002 rev A"]);
  expect(await find("n_x")).toEqual(["item PP-002 rev A"]); // % and _ are plain characters
  for (const t of ["l", "--", "%%", "zzz", "label zzz", "'; drop table items; --"]) expect(await find(t), t).toEqual([]);
  // Another shop finds nothing of this one.
  const other = await shop(env.app);
  for (const t of ["lb001", "generale", "sew001", "societe"]) expect(await find(t, other.call), t).toEqual([]);
});
