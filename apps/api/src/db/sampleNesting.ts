/**
 * Adds a small set of nesting samples to a shop that already exists: one sheet material with
 * stock, three parts with their DXF drawings, one customer, and two orders. The first order is
 * already nested; the second waits under Nesting for someone to try.
 *
 * It only adds records, all marked DEMO, and changes none that are there. Everything is saved
 * together or not at all, and a second run does nothing.
 *
 *   npx tsx src/db/sampleNesting.ts <owner e-mail> [folder with the sample DXF files]
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { and, eq, inArray } from "drizzle-orm";
import type { FlatPattern } from "@ironline/shared";
import type { Ctx } from "../ctx.ts";
import { createCustomer } from "../services/customers.ts";
import { saveUpload, UPLOAD_DIR } from "../services/files.ts";
import { receive } from "../services/inventory.ts";
import { createItem, createWorkCenter, getItem, updateItem } from "../services/items.ts";
import { createNest, setFlat, setSheet } from "../services/nests.ts";
import { changeQuoteStatus, convertQuote, createQuote } from "../services/quotes.ts";
import { createDb, type Db } from "./client.ts";
import { items, jobs, memberships, users, workCenters } from "./schema.ts";

const SHEET = "DEMO-STEEL-2MM";
const PARTS = [
  { key: "bracket", partNumber: "DEMO-BRACKET", description: "Sample: steel bracket", cutHours: 0.01, bend: true },
  { key: "gusset", partNumber: "DEMO-GUSSET", description: "Sample: steel gusset", cutHours: 0.006, bend: false },
  { key: "cover", partNumber: "DEMO-COVER", description: "Sample: steel cover", cutHours: 0.015, bend: true },
] as const;
type Key = (typeof PARTS)[number]["key"];

export async function addNestingSamples(root: Db, ctx: Ctx, dxfDir: string) {
  const [there] = await root.select({ id: items.id }).from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.partNumber, SHEET)));
  if (there) return null;
  const drawings = new Map<Key, Buffer>();
  for (const p of PARTS) drawings.set(p.key, await readFile(join(dxfDir, `sample-${p.key}.dxf`)));
  const files: string[] = [];
  try {
    return await root.transaction(async (tx) => {
      const db = tx as unknown as Db;

      // Use the shop's own machines when it has them.
      const machine = async (code: string, name: string, hourlyRate: number) => {
        const [have] = await db.select({ id: workCenters.id }).from(workCenters).where(and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.code, code), eq(workCenters.active, true)));
        return have ?? createWorkCenter(db, ctx, { code: `DEMO-${code}`, name, kind: "machine", hourlyRate, capacityHoursPerDay: 8, atPlannedTime: "continue", active: true });
      };
      const laser = await machine("LASER", "Sample laser", 150);
      const brake = await machine("BRAKE", "Sample press brake", 85);

      const base = { revision: "A", salePrice: 0, active: true, routing: [], bom: [] };
      const sheet = await createItem(db, ctx, { ...base, partNumber: SHEET, description: "Sample: steel sheet 2 mm, 3000 × 1500 mm", type: "material", uom: "m2", unitCost: 19 });
      await setSheet(db, ctx, sheet.id, { sheetL: 3000, sheetW: 1500, thickness: 2 });
      await receive(db, ctx, { itemId: sheet.id, quantity: 4 * 4.5, unitCost: 19, dimensions: "4 sheets 3000 x 1500 mm", supplier: "Sample supplier", note: "Sample stock" });

      const made = {} as Record<Key, Awaited<ReturnType<typeof getItem>>>;
      for (const p of PARTS) {
        // The drawing first: the blank it needs decides how much sheet goes in the bill of material.
        const item = await createItem(db, ctx, { ...base, partNumber: p.partNumber, description: p.description, type: "manufactured", uom: "ea", unitCost: 0 });
        const name = `sample-${p.key}.dxf`;
        const file = await saveUpload(db, ctx, "item", item.id, { filename: name, mimetype: "image/vnd.dxf", file: Readable.from([drawings.get(p.key)!]) });
        files.push(file.storageKey);
        const flat = (await setFlat(db, ctx, item.id, { source: "dxf", attachmentId: file.id })).flat as FlatPattern;
        made[p.key] = await updateSample(db, ctx, item.id, {
          routing: [
            { workCenterId: laser.id, description: "Cut from sheet", setupHours: 0.25, runHoursPerUnit: p.cutHours },
            ...(p.bend ? [{ workCenterId: brake.id, description: "Bend", setupHours: 0.25, runHoursPerUnit: 0.02 }] : []),
          ],
          bom: [{ componentItemId: sheet.id, quantityPer: Math.ceil((flat.w * flat.h) / 100) / 10000, scrapPct: 15 }],
        });
      }

      const customer = await createCustomer(db, ctx, { name: "DEMO Sample customer", status: "active", paymentTermsDays: 30, billingAddress: {}, shippingAddress: {}, email: null });
      const order = async (po: string, leadTimeDays: number, lines: [Key, number][]) => {
        const q = await createQuote(db, ctx, {
          customerId: customer.id, leadTimeDays, notes: "Sample data to try nesting.",
          lines: lines.map(([key, quantity]) => {
            const it = made[key];
            return {
              itemId: it.id, description: it.description, quantity, markupPct: 25, packagingPerUnit: 0,
              operations: it.routing.map((r) => ({ workCenterId: r.workCenterId, description: r.description, setupHours: r.setupHours, runHoursPerUnit: r.runHoursPerUnit, rate: null })),
              materials: it.bom.map((b) => ({ kind: "material" as const, itemId: b.componentItemId, description: `${b.partNumber} ${b.description}`, quantityPer: b.quantityPer, unitCost: b.unitCost, scrapPct: b.scrapPct, perLot: false })),
            };
          }),
        });
        await changeQuoteStatus(db, ctx, q.id, "send");
        await convertQuote(db, ctx, q.id, { customerPo: po, lineIds: [], createJobs: true, dueMode: "quoted" });
      };
      const partIds = PARTS.map((p) => made[p.key].id);
      const sampleJobs = () => db.select({ id: jobs.id, number: jobs.number, quantity: jobs.quantity }).from(jobs).where(and(eq(jobs.orgId, ctx.orgId), inArray(jobs.itemId, partIds))).orderBy(jobs.number);

      await order("DEMO-PO-1", 10, [["bracket", 40], ["cover", 12]]);
      const first = await sampleJobs();
      const nest = await createNest(db, ctx, {
        itemId: sheet.id, workCenterId: laser.id, lines: first.map((j) => ({ jobId: j.id, quantity: j.quantity })),
        gap: 5, margin: 10, keepOffcuts: true, useRemnants: true, notes: "Sample nest: open it and download the DXF.",
      });
      await order("DEMO-PO-2", 15, [["bracket", 60], ["gusset", 80], ["cover", 16]]);
      const all = await sampleJobs();
      const nested = new Set(first.map((j) => j.id));
      return { nest: nest.number, nestId: nest.id, sheetId: sheet.id, laserId: laser.id, nestedJobs: first.map((j) => j.number), waitingJobs: all.filter((j) => !nested.has(j.id)).map((j) => j.number) };
    });
  } catch (e) {
    // Nothing was saved, so the copied drawings belong to nothing.
    await Promise.all(files.map((k) => rm(join(UPLOAD_DIR, k), { force: true })));
    throw e;
  }
}

async function updateSample(db: Db, ctx: Ctx, id: string, change: Pick<Parameters<typeof updateItem>[3], "routing" | "bom">) {
  const it = await getItem(db, ctx, id);
  await updateItem(db, ctx, id, { partNumber: it.partNumber, revision: it.revision, description: it.description, type: "manufactured", uom: it.uom, unitCost: 0, salePrice: 0, active: true, ...change });
  return getItem(db, ctx, id);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [email, dir = join(import.meta.dirname, "../../../web/public/sample-dxf")] = process.argv.slice(2);
  if (!email) throw new Error("Give the e-mail of the shop's owner");
  const { db, pool } = createDb();
  try {
    const owners = await db.select({ orgId: memberships.orgId, userId: memberships.userId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(users.email, email), eq(memberships.role, "owner")));
    if (owners.length !== 1) throw new Error(`That e-mail owns ${owners.length} shops; it must own exactly one`);
    const done = await addNestingSamples(db, { ...owners[0]!, role: "owner" }, dir);
    console.log(done ? `Samples added: ${JSON.stringify(done)}` : "The samples are already there: nothing changed.");
  } finally {
    await pool.end();
  }
}
