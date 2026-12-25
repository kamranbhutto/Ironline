import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb } from "../db/client.ts";
import { addNestingSamples } from "../db/sampleNesting.ts";
import { items, memberships } from "../db/schema.ts";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
const { db, pool } = createDb(process.env.TEST_DATABASE_URL ?? "postgresql:///ironline_test?host=/var/run/postgresql");
beforeAll(async () => {
  env = await setupApp();
});
afterAll(async () => {
  await env.close();
  await pool.end();
});

const DXF_DIR = join(import.meta.dirname, "../../../web/public/sample-dxf");

it("adds the nesting samples once, all or nothing, without touching the shop's own records", async () => {
  const { call } = await shop(env.app);
  const own = (await call("POST", "/items", { partNumber: "OWN-1", description: "The shop's own part" })).body;
  const laser = (await call("POST", "/work-centers", { code: "LASER", name: "Our laser", hourlyRate: 99 })).body;
  const [row] = await db.select({ orgId: items.orgId }).from(items).where(eq(items.id, own.id));
  const [m] = await db.select({ userId: memberships.userId }).from(memberships).where(eq(memberships.orgId, row!.orgId));
  const ctx = { orgId: row!.orgId, userId: m!.userId, role: "owner" as const };
  const before = (await call("GET", `/items/${own.id}`)).body;

  // Drawings missing: nothing at all is left behind.
  await expect(addNestingSamples(db, ctx, "/no/such/folder")).rejects.toThrow();
  expect((await call("GET", "/items")).body).toHaveLength(1);
  expect((await call("GET", "/work-centers")).body).toHaveLength(1);

  const done = (await addNestingSamples(db, ctx, DXF_DIR))!;
  expect(done.laserId).toBe(laser.id);
  expect(done.nestedJobs).toHaveLength(2);
  expect(done.waitingJobs).toHaveLength(3);

  // The nest is laid out from the sample stock, and the second order waits to be nested.
  const nest = (await call("GET", `/nests/${done.nestId}`)).body;
  expect(nest.status).toBe("planned");
  expect(nest.layout.every((s: { lotId: string | null }) => s.lotId)).toBe(true);
  const groups = (await call("GET", "/nests/candidates")).body.groups;
  expect(groups).toEqual([expect.objectContaining({ partNumber: "DEMO-STEEL-2MM", jobs: 3, parts: 156, noFlat: 0 })]);
  const waiting = (await call("GET", `/nests/candidates?itemId=${done.sheetId}&workCenterId=${done.laserId}`)).body.jobs;
  const prev = await call("POST", "/nests/preview", { itemId: done.sheetId, workCenterId: done.laserId, lines: waiting.map((j: { jobId: string; remaining: number }) => ({ jobId: j.jobId, quantity: j.remaining })) });
  expect(prev.status).toBe(200);
  expect(prev.body.summary).toMatchObject({ parts: 156, toBuy: 0 });

  const count = (await call("GET", "/items")).body.length;
  expect(await addNestingSamples(db, ctx, DXF_DIR)).toBeNull();
  expect((await call("GET", "/items")).body).toHaveLength(count);
  expect((await call("GET", `/items/${own.id}`)).body).toEqual(before);
});
