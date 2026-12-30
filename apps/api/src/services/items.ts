import { and, asc, eq, getTableColumns, ilike, inArray, or, sql } from "drizzle-orm";
import type { ItemInput, WorkCenterInput } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import { bomLines, items, jobMaterials, jobOperations, jobs, nests, purchaseOrderLines, quoteLineMaterials, quoteLineOperations, quoteLines, routingOperations, salesOrderLines, stockLots, stockTransactions, workCenters } from "../db/schema.ts";
import { badRequest, conflict, EDITORS, notFound, requireRole, type Ctx } from "../ctx.ts";
import { assertOwned, like, logEvent } from "./common.ts";
import { dropFilesOf } from "./files.ts";

// ── Work centers ────────────────────────────────────────────────────────────

export async function listWorkCenters(db: Db, ctx: Ctx) {
  return db.select().from(workCenters).where(eq(workCenters.orgId, ctx.orgId)).orderBy(asc(workCenters.code));
}

async function wcCodeTaken(db: Db, ctx: Ctx, code: string, exceptId?: string) {
  const rows = await db.select({ id: workCenters.id }).from(workCenters).where(and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.code, code)));
  return rows.some((r) => r.id !== exceptId);
}

export async function createWorkCenter(db: Db, ctx: Ctx, input: WorkCenterInput) {
  requireRole(ctx, EDITORS);
  if (await wcCodeTaken(db, ctx, input.code)) throw conflict("Work center {code} already exists", { code: input.code });
  const [row] = await db.insert(workCenters).values({ ...input, orgId: ctx.orgId }).returning();
  return row!;
}

export async function updateWorkCenter(db: Db, ctx: Ctx, id: string, input: Partial<WorkCenterInput>) {
  requireRole(ctx, EDITORS);
  if (input.code && (await wcCodeTaken(db, ctx, input.code, id))) throw conflict("Work center {code} already exists", { code: input.code });
  return db.transaction(async (tx) => {
    const mine = and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.id, id));
    const [before] = await tx.select().from(workCenters).where(mine).for("update");
    if (!before) throw notFound("Work center");
    if (input.countByClock && !before.countByClock) {
      // Switched on while steps already have time on them: count from now on, not the time before.
      const { rebaseClock } = await import("./floor.ts");
      for (const o of await tx.select({ id: jobOperations.id }).from(jobOperations).where(and(eq(jobOperations.workCenterId, id), inArray(jobOperations.status, ["ready", "running"])))) await rebaseClock(tx, o.id);
    }
    const [row] = await tx.update(workCenters).set({ ...input, updatedAt: new Date() }).where(mine).returning();
    return row!;
  });
}

/** Delete a work center created by mistake. One that a part, quote, job or nest uses stays. */
export async function deleteWorkCenter(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, EDITORS);
  await db.transaction(async (tx) => {
    // The lock makes anyone choosing this work center at the same moment wait for the outcome.
    const [row] = await tx.select().from(workCenters).where(and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.id, id))).for("update");
    if (!row) throw notFound("Work center");
    const uses = [
      [quoteLineOperations, "This work center is on a quote, so it cannot be deleted. Untick Active instead."],
      [jobOperations, "This work center is on a job, so it cannot be deleted. Untick Active instead."],
      [nests, "This work center is on a nest, so it cannot be deleted. Untick Active instead."],
    ] as const;
    for (const [table, message] of uses) {
      if ((await tx.select({ id: table.id }).from(table).where(eq(table.workCenterId, id)).limit(1)).length) throw conflict(message);
    }
    const parts = await tx.selectDistinct({ partNumber: items.partNumber }).from(routingOperations).innerJoin(items, eq(items.id, routingOperations.itemId)).where(eq(routingOperations.workCenterId, id)).orderBy(asc(items.partNumber)).limit(6);
    if (parts.length) {
      const names = parts.slice(0, 5).map((p) => p.partNumber).join(", ") + (parts.length > 5 ? "…" : "");
      throw conflict("This work center is in the operations of: {parts}. Take it out there first.", { parts: names });
    }
    await tx.delete(workCenters).where(eq(workCenters.id, id));
    await logEvent(tx, ctx, "work_center", id, "deleted", { code: row.code, name: row.name });
  });
}

// ── Items with routing and BOM ──────────────────────────────────────────────

export async function listItems(db: Db, ctx: Ctx, opts: { q?: string; type?: string } = {}) {
  const where = [eq(items.orgId, ctx.orgId)];
  if (opts.q) where.push(or(ilike(items.partNumber, like(opts.q)), ilike(items.description, like(opts.q)))!);
  if (opts.type) where.push(eq(items.type, opts.type));
  // The flat pattern's outline can be large: the list only says whether there is one.
  const { flat, ...cols } = getTableColumns(items);
  void flat;
  return db
    .select({ ...cols, hasFlat: sql<boolean>`${items.flat} is not null` })
    .from(items)
    .where(and(...where))
    .orderBy(asc(items.partNumber), asc(items.revision))
    .limit(500);
}

export async function getItem(db: Db | Tx, ctx: Ctx, id: string) {
  const [item] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, id)));
  if (!item) throw notFound("Item");
  const [routing, bom] = await Promise.all([
    db
      .select({
        id: routingOperations.id,
        sequence: routingOperations.sequence,
        workCenterId: routingOperations.workCenterId,
        workCenterCode: workCenters.code,
        workCenterName: workCenters.name,
        rate: workCenters.hourlyRate,
        description: routingOperations.description,
        setupHours: routingOperations.setupHours,
        runHoursPerUnit: routingOperations.runHoursPerUnit,
      })
      .from(routingOperations)
      .innerJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
      .where(and(eq(routingOperations.orgId, ctx.orgId), eq(routingOperations.itemId, id)))
      .orderBy(asc(routingOperations.sequence)),
    db
      .select({
        id: bomLines.id,
        sequence: bomLines.sequence,
        componentItemId: bomLines.componentItemId,
        partNumber: items.partNumber,
        description: items.description,
        unitCost: items.unitCost,
        uom: items.uom,
        type: items.type,
        quantityPer: bomLines.quantityPer,
        scrapPct: bomLines.scrapPct,
      })
      .from(bomLines)
      .innerJoin(items, eq(items.id, bomLines.componentItemId))
      .where(and(eq(bomLines.orgId, ctx.orgId), eq(bomLines.parentItemId, id)))
      .orderBy(asc(bomLines.sequence)),
  ]);
  return { ...item, routing, bom };
}

/** A part cannot contain one that already contains it, at any level: costs and jobs would go round in circles. */
async function assertNoLoop(tx: Tx, ctx: Ctx, itemId: string, components: string[]) {
  // Each part below remembers which of the chosen components it came through, to name it.
  const via = new Map(components.map((c) => [c, c]));
  let level = [...via.keys()];
  while (level.length) {
    const below = await tx
      .select({ parent: bomLines.parentItemId, id: bomLines.componentItemId })
      .from(bomLines)
      .where(and(eq(bomLines.orgId, ctx.orgId), inArray(bomLines.parentItemId, level)));
    level = [];
    for (const b of below) {
      if (b.id === itemId) {
        const [part] = await tx.select({ partNumber: items.partNumber }).from(items).where(eq(items.id, via.get(b.parent)!));
        throw conflict("{part} already contains this part, so it cannot be put inside it.", { part: part!.partNumber });
      }
      if (!via.has(b.id)) (via.set(b.id, via.get(b.parent)!), level.push(b.id));
    }
  }
}

async function writeStructure(tx: Tx, ctx: Ctx, itemId: string, input: Pick<ItemInput, "routing" | "bom">) {
  await assertOwned(tx, workCenters, input.routing.map((r) => r.workCenterId), ctx.orgId, "work center");
  await assertOwned(tx, items, input.bom.map((b) => b.componentItemId), ctx.orgId, "component item");
  if (input.bom.some((b) => b.componentItemId === itemId)) throw badRequest("An item cannot be a component of itself");
  await assertNoLoop(tx, ctx, itemId, input.bom.map((b) => b.componentItemId));
  await tx.delete(routingOperations).where(eq(routingOperations.itemId, itemId));
  await tx.delete(bomLines).where(eq(bomLines.parentItemId, itemId));
  if (input.routing.length) {
    await tx.insert(routingOperations).values(
      input.routing.map((r, i) => ({ ...r, orgId: ctx.orgId, itemId, sequence: (i + 1) * 10 })),
    );
  }
  if (input.bom.length) {
    await tx.insert(bomLines).values(
      input.bom.map((b, i) => ({ ...b, orgId: ctx.orgId, parentItemId: itemId, sequence: (i + 1) * 10 })),
    );
  }
}

/** Pieces per job assumed when spreading a made part's setup over its cost (same as the part page). */
export const COST_BATCH = 10;

/** Most parts one save may re-cost (the part and every assembly above it). */
const MAX_RECOST = 500;

/** A made part's cost from its routing (setup over COST_BATCH pieces) and its components' current costs. */
async function costOf(tx: Tx, itemId: string) {
  const ops = await tx
    .select({ setup: routingOperations.setupHours, run: routingOperations.runHoursPerUnit, rate: workCenters.hourlyRate })
    .from(routingOperations)
    .innerJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
    .where(eq(routingOperations.itemId, itemId));
  const mats = await tx
    .select({ per: bomLines.quantityPer, scrap: bomLines.scrapPct, cost: items.unitCost, type: items.type })
    .from(bomLines)
    .innerJoin(items, eq(items.id, bomLines.componentItemId))
    .where(eq(bomLines.parentItemId, itemId));
  const labor = ops.reduce((a, o) => a + (o.setup * o.rate) / COST_BATCH + o.run * o.rate, 0);
  const material = mats.reduce((a, m) => a + m.cost * m.per * (m.type === "material" ? 1 + m.scrap / 100 : 1), 0);
  return Math.round((labor + material) * 10000) / 10000;
}

/**
 * Keep a made part's standard cost up to date, and every assembly that uses it: routing (setup
 * spread over COST_BATCH pieces, plus run time) plus its bill of materials, where made pieces
 * use their own standard cost. The part and all assemblies above it are gathered once (capped),
 * then re-costed bottom-up in a few passes until nothing changes.
 */
export async function refreshStandardCost(tx: Tx, ctx: Ctx, itemId: string) {
  const affected = [itemId];
  const seen = new Set(affected);
  for (let i = 0; i < affected.length && affected.length < MAX_RECOST; i++) {
    const parents = await tx.select({ id: bomLines.parentItemId }).from(bomLines).where(and(eq(bomLines.orgId, ctx.orgId), eq(bomLines.componentItemId, affected[i]!)));
    for (const p of parents) if (!seen.has(p.id)) (seen.add(p.id), affected.push(p.id));
  }
  const made = await tx.select({ id: items.id, cost: items.unitCost }).from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.type, "manufactured"), inArray(items.id, affected)));
  const current = new Map(made.map((m) => [m.id, m.cost]));
  // Each pass settles one more level of the tree; deep trees are rare, so a few passes suffice.
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const id of current.keys()) {
      const cost = await costOf(tx, id);
      if (cost !== current.get(id)) {
        current.set(id, cost);
        await tx.update(items).set({ unitCost: cost }).where(eq(items.id, id));
        changed = true;
      }
    }
    if (!changed) break;
  }
}

async function partTaken(db: Db | Tx, ctx: Ctx, partNumber: string, revision: string, exceptId?: string) {
  const rows = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.orgId, ctx.orgId), eq(items.partNumber, partNumber), eq(items.revision, revision)));
  return rows.some((r) => r.id !== exceptId);
}

export async function createItem(db: Db, ctx: Ctx, input: ItemInput) {
  requireRole(ctx, EDITORS);
  const { routing, bom, ...fields } = input;
  return db.transaction(async (tx) => {
    if (await partTaken(tx, ctx, fields.partNumber, fields.revision)) {
      throw conflict("Part {partNumber} rev {revision} already exists", { partNumber: fields.partNumber, revision: fields.revision });
    }
    const [row] = await tx
      .insert(items)
      .values({ ...fields, orgId: ctx.orgId, createdBy: ctx.userId, updatedBy: ctx.userId })
      .returning();
    await writeStructure(tx, ctx, row!.id, { routing, bom });
    await refreshStandardCost(tx, ctx, row!.id);
    await logEvent(tx, ctx, "item", row!.id, "created", { partNumber: row!.partNumber });
    return getItem(tx, ctx, row!.id);
  });
}

export async function updateItem(db: Db, ctx: Ctx, id: string, input: ItemInput) {
  requireRole(ctx, EDITORS);
  const { routing, bom, ...fields } = input;
  return db.transaction(async (tx) => {
    if (await partTaken(tx, ctx, fields.partNumber, fields.revision, id)) {
      throw conflict("Part {partNumber} rev {revision} already exists", { partNumber: fields.partNumber, revision: fields.revision });
    }
    const [row] = await tx
      .update(items)
      .set({ ...fields, updatedAt: new Date(), updatedBy: ctx.userId })
      .where(and(eq(items.orgId, ctx.orgId), eq(items.id, id)))
      .returning();
    if (!row) throw notFound("Item");
    await writeStructure(tx, ctx, id, { routing, bom });
    await refreshStandardCost(tx, ctx, id);
    await logEvent(tx, ctx, "item", id, "updated");
    return getItem(tx, ctx, id);
  });
}

/**
 * Delete a part created by mistake, with its drawings. Only one that was never used: a part on a
 * quote, order, job, purchase, nest or in stock is history and can only be made inactive.
 */
export async function deleteItem(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, EDITORS);
  const removeFiles = await db.transaction(async (tx) => {
    // The lock makes anyone adding this part to a document at the same moment wait for the outcome.
    const [row] = await tx.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, id))).for("update");
    if (!row) throw notFound("Item");
    const [parent] = await tx.select({ partNumber: items.partNumber }).from(bomLines).innerJoin(items, eq(items.id, bomLines.parentItemId)).where(eq(bomLines.componentItemId, id)).limit(1);
    if (parent) throw conflict("This part is in the bill of material of {part}. Take it out there first.", { part: parent.partNumber });
    const uses = [
      [quoteLines, "This part is on a quote, so it cannot be deleted. Set it to Inactive instead."],
      [quoteLineMaterials, "This part is on a quote, so it cannot be deleted. Set it to Inactive instead."],
      [salesOrderLines, "This part is on a sales order, so it cannot be deleted. Set it to Inactive instead."],
      [jobs, "This part is on a job, so it cannot be deleted. Set it to Inactive instead."],
      [jobMaterials, "This part is on a job, so it cannot be deleted. Set it to Inactive instead."],
      [nests, "This part is on a nest, so it cannot be deleted. Set it to Inactive instead."],
      [purchaseOrderLines, "This part is on a purchase order, so it cannot be deleted. Set it to Inactive instead."],
      [stockLots, "This part has stock history, so it cannot be deleted. Set it to Inactive instead."],
      [stockTransactions, "This part has stock history, so it cannot be deleted. Set it to Inactive instead."],
    ] as const;
    for (const [table, message] of uses) {
      if ((await tx.select({ id: table.id }).from(table).where(eq(table.itemId, id)).limit(1)).length) throw conflict(message);
    }
    const files = await dropFilesOf(tx, ctx, "item", id);
    await tx.delete(items).where(eq(items.id, id));
    await logEvent(tx, ctx, "item", id, "deleted", { partNumber: row.partNumber, revision: row.revision, description: row.description });
    return files;
  });
  await removeFiles();
}
