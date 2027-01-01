import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { materialCost, operationCost, type JobStatus } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import {
  bomLines,
  customers,
  events,
  users,
  items,
  jobMaterials,
  jobOperations,
  jobs,
  quoteLineMaterials,
  quoteLineOperations,
  routingOperations,
  salesOrderLines,
  salesOrders,
  workCenters,
} from "../db/schema.ts";
import { badRequest, conflict, EDITORS, notFound, requireRole, type Ctx } from "../ctx.ts";
import { like, logEvent, nextNumber } from "./common.ts";
import { copyPlanToJob } from "./quality.ts";
import { materialAvailability } from "./inventory.ts";
import { cascadeStatus, childrenOf, onJobComplete, openChildren, passPartsOn, spawnChildren } from "./subjobs.ts";
import { missingForLine, refreshOrderForJob, refreshOrderStatus } from "./salesOrders.ts";

/** Orders that still take work; a cancelled, shipped or closed order gets no new or released jobs. */
const OPEN_ORDER = ["draft", "confirmed", "in_production", "ready"];

/** Refuse work for an order that is no longer open (follows piece jobs up to their assembly). */
async function assertOrderOpen(tx: Tx, ctx: Ctx, lineId: string | null, parentJobId: string | null) {
  for (let depth = 0; !lineId && parentJobId && depth < 10; depth++) {
    const [parent] = await tx.select({ lineId: jobs.salesOrderLineId, parentJobId: jobs.parentJobId }).from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, parentJobId)));
    lineId = parent?.lineId ?? null;
    parentJobId = parent?.parentJobId ?? null;
  }
  if (!lineId) return;
  const [o] = await tx.select({ number: salesOrders.number, status: salesOrders.status }).from(salesOrderLines).innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId)).where(eq(salesOrderLines.id, lineId));
  if (o && !OPEN_ORDER.includes(o.status)) throw conflict("Order {number} is no longer open (cancelled, shipped or closed): it takes no new work.", { number: o.number });
}

/**
 * Create a job for one sales-order line. Operations and materials come from the quote
 * line it was sold from (what was priced), or else from the item's routing and BOM.
 */
export async function createJobForOrderLine(tx: Tx, ctx: Ctx, salesOrderLineId: string, quantity?: number) {
  const [line] = await tx
    .select()
    .from(salesOrderLines)
    .where(and(eq(salesOrderLines.orgId, ctx.orgId), eq(salesOrderLines.id, salesOrderLineId)));
  if (!line) throw notFound("Sales order line");
  await assertOrderOpen(tx, ctx, line.id, null);
  const q = quantity ?? line.quantity;

  let ops: { workCenterId: string | null; description: string | null; setupHours: number; runHoursPerUnit: number; rate: number }[] = [];
  let mats: { kind: string; itemId: string | null; description: string; quantityPer: number; unitCost: number; scrapPct: number; perLot: boolean }[] = [];

  if (line.quoteLineId) {
    ops = await tx.select().from(quoteLineOperations).where(eq(quoteLineOperations.quoteLineId, line.quoteLineId)).orderBy(asc(quoteLineOperations.sequence));
    mats = await tx.select().from(quoteLineMaterials).where(eq(quoteLineMaterials.quoteLineId, line.quoteLineId)).orderBy(asc(quoteLineMaterials.sequence));
  }
  // A quote line for a catalogue part with no routing of its own uses the part's routing and BOM.
  if (!ops.length && !mats.length && line.itemId) {
    ops = await tx
      .select({
        workCenterId: routingOperations.workCenterId,
        description: routingOperations.description,
        setupHours: routingOperations.setupHours,
        runHoursPerUnit: routingOperations.runHoursPerUnit,
        rate: workCenters.hourlyRate,
      })
      .from(routingOperations)
      .innerJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
      .where(eq(routingOperations.itemId, line.itemId))
      .orderBy(asc(routingOperations.sequence));
    const bom = await tx
      .select({
        itemId: bomLines.componentItemId,
        description: items.description,
        partNumber: items.partNumber,
        type: items.type,
        quantityPer: bomLines.quantityPer,
        unitCost: items.unitCost,
        scrapPct: bomLines.scrapPct,
      })
      .from(bomLines)
      .innerJoin(items, eq(items.id, bomLines.componentItemId))
      .where(eq(bomLines.parentItemId, line.itemId))
      .orderBy(asc(bomLines.sequence));
    mats = bom.map((b) => ({
      kind: b.type === "service" ? "service" : "material",
      itemId: b.itemId,
      description: `${b.partNumber} ${b.description}`,
      quantityPer: b.quantityPer,
      unitCost: b.unitCost,
      scrapPct: b.scrapPct,
      perLot: false,
    }));
  }

  const opCosts = ops.map((o) => operationCost(o, q));
  const matCosts = mats.map((m) => materialCost({ ...m, kind: m.kind as "material" | "service" }, q));
  const estimatedCost = Math.round([...opCosts, ...matCosts].reduce((a, b) => a + b, 0) * 10000) / 10000;

  const number = await nextNumber(tx, ctx.orgId, "job");
  const [job] = await tx
    .insert(jobs)
    .values({
      orgId: ctx.orgId,
      number,
      salesOrderLineId: line.id,
      itemId: line.itemId,
      description: line.description,
      quantity: q,
      dueDate: line.dueDate,
      estimatedCost,
      createdBy: ctx.userId,
    })
    .returning();
  if (ops.length) {
    await tx.insert(jobOperations).values(
      ops.map((o, i) => ({
        orgId: ctx.orgId,
        jobId: job!.id,
        sequence: (i + 1) * 10,
        workCenterId: o.workCenterId,
        description: o.description,
        setupHours: o.setupHours,
        runHoursPerUnit: o.runHoursPerUnit,
        rate: o.rate,
        estimatedCost: opCosts[i]!,
      })),
    );
  }
  if (mats.length) {
    await tx.insert(jobMaterials).values(
      mats.map((m, i) => ({
        orgId: ctx.orgId,
        jobId: job!.id,
        sequence: (i + 1) * 10,
        kind: m.kind,
        itemId: m.itemId,
        description: m.description,
        quantityRequired: m.perLot
          ? m.quantityPer
          : Math.round(m.quantityPer * q * (m.kind === "material" ? 1 + m.scrapPct / 100 : 1) * 10000) / 10000,
        unitCost: m.unitCost,
        estimatedCost: matCosts[i]!,
      })),
    );
  }
  await tx
    .update(salesOrders)
    .set({ status: "in_production", updatedAt: new Date() })
    .where(and(eq(salesOrders.id, line.salesOrderId), eq(salesOrders.status, "confirmed")));
  await copyPlanToJob(tx, ctx, job!.id, line.itemId);
  // Pieces made in house get their own linked jobs.
  await spawnChildren(tx, ctx, job!, new Set(line.itemId ? [line.itemId] : []));
  await logEvent(tx, ctx, "job", job!.id, "created", { number, salesOrderLineId: line.id });
  return job!;
}

export async function createJobFromOrderLine(db: Db, ctx: Ctx, salesOrderLineId: string) {
  requireRole(ctx, EDITORS);
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ number: jobs.number, status: jobs.status, quantity: jobs.quantity, quantityCompleted: jobs.quantityCompleted })
      .from(jobs)
      .where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.salesOrderLineId, salesOrderLineId), sql`${jobs.status} <> 'cancelled'`));
    if (!existing.length) return createJobForOrderLine(tx, ctx, salesOrderLineId);
    // A line that already has jobs gets one more only for the parts still missing (scrap on a
    // finished job): ordered − made − what open jobs will still make.
    const [line] = await tx.select({ quantity: salesOrderLines.quantity, salesOrderId: salesOrderLines.salesOrderId }).from(salesOrderLines).where(eq(salesOrderLines.id, salesOrderLineId)).for("update");
    const missing = missingForLine(line!.quantity, existing);
    if (missing <= 0) {
      const open = existing.find((j) => ["planned", "released", "in_progress"].includes(j.status));
      throw conflict(open ? "Job {number} already exists for this line" : "Every part of this line is made", { number: (open ?? existing[0]!).number });
    }
    const job = await createJobForOrderLine(tx, ctx, salesOrderLineId, missing);
    await logEvent(tx, ctx, "job", job.id, "remake", { quantity: missing });
    await refreshOrderStatus(tx, ctx, line!.salesOrderId);
    return job;
  });
}

export async function listJobs(db: Db, ctx: Ctx, opts: { q?: string; status?: string } = {}) {
  const where = [eq(jobs.orgId, ctx.orgId)];
  if (opts.status === "open") where.push(inArray(jobs.status, ["planned", "released", "in_progress"]));
  else if (opts.status) where.push(eq(jobs.status, opts.status));
  if (opts.q) where.push(or(ilike(jobs.number, like(opts.q)), ilike(jobs.description, like(opts.q)), ilike(customers.name, like(opts.q)))!);
  return db
    .select({
      id: jobs.id,
      number: jobs.number,
      description: jobs.description,
      quantity: jobs.quantity,
      quantityCompleted: jobs.quantityCompleted,
      dueDate: jobs.dueDate,
      priority: jobs.priority,
      status: jobs.status,
      estimatedCost: jobs.estimatedCost,
      actualCost: jobs.actualCost,
      // A piece job has no order line of its own: show its assembly's order and customer.
      salesOrderId: sql<string | null>`coalesce(${salesOrders.id}, (select so.id from jobs pj join sales_order_lines l on l.id = pj.sales_order_line_id join sales_orders so on so.id = l.sales_order_id where pj.id = ${jobs.parentJobId}))`,
      salesOrderNumber: sql<string | null>`coalesce(${salesOrders.number}, (select so.number from jobs pj join sales_order_lines l on l.id = pj.sales_order_line_id join sales_orders so on so.id = l.sales_order_id where pj.id = ${jobs.parentJobId}))`,
      customerName: sql<string | null>`coalesce(${customers.name}, (select c.name from jobs pj join sales_order_lines l on l.id = pj.sales_order_line_id join sales_orders so on so.id = l.sales_order_id join customers c on c.id = so.customer_id where pj.id = ${jobs.parentJobId}))`,
      operationsDone: sql<number>`(select count(*)::int from job_operations o where o.job_id = ${jobs.id} and o.status = 'done')`,
      operationsTotal: sql<number>`(select count(*)::int from job_operations o where o.job_id = ${jobs.id})`,
    })
    .from(jobs)
    .leftJoin(salesOrderLines, eq(salesOrderLines.id, jobs.salesOrderLineId))
    .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .leftJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(...where))
    .orderBy(asc(jobs.dueDate), desc(jobs.priority), asc(jobs.number))
    .limit(500);
}

export async function getJob(db: Db | Tx, ctx: Ctx, id: string) {
  const [job] = await db
    .select({
      job: jobs,
      salesOrderId: salesOrders.id,
      salesOrderNumber: salesOrders.number,
      customerPo: salesOrders.customerPo,
      customerId: customers.id,
      customerName: customers.name,
      unitPrice: salesOrderLines.unitPrice,
      part: { partNumber: items.partNumber, revision: items.revision, name: items.description, type: items.type, uom: items.uom, packSpec: items.packSpec },
    })
    .from(jobs)
    .leftJoin(salesOrderLines, eq(salesOrderLines.id, jobs.salesOrderLineId))
    .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .leftJoin(customers, eq(customers.id, salesOrders.customerId))
    .leftJoin(items, eq(items.id, jobs.itemId))
    .where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, id)));
  if (!job) throw notFound("Job");
  const [operations, materials] = await Promise.all([
    db
      .select({ op: jobOperations, workCenterCode: workCenters.code, workCenterName: workCenters.name })
      .from(jobOperations)
      .leftJoin(workCenters, eq(workCenters.id, jobOperations.workCenterId))
      .where(eq(jobOperations.jobId, id))
      .orderBy(asc(jobOperations.sequence)),
    db
      .select({
        m: jobMaterials,
        // Stock of the material right now, and what is still to arrive on open purchase orders.
        onOrder: sql<number | null>`(select coalesce(sum(greatest(pl.quantity - pl.quantity_received, 0)), 0)::float from purchase_order_lines pl join purchase_orders p on p.id = pl.purchase_order_id where pl.item_id = "job_materials"."item_id" and p.status in ('draft', 'sent', 'partial'))`,
        uom: items.uom,
      })
      .from(jobMaterials)
      .leftJoin(items, eq(items.id, jobMaterials.itemId))
      .where(eq(jobMaterials.jobId, id))
      .orderBy(asc(jobMaterials.sequence))
      .then(async (rows) => {
        // Stock, and what of it is kept for jobs released earlier (they get it first).
        const avail = new Map((await materialAvailability(db, [id])).map((a) => [a.id, a]));
        return rows.map((r) => {
          const a = avail.get(r.m.id);
          return { ...r.m, onHand: a ? a.onHand : r.m.itemId ? 0 : null, reserved: a?.reserved ?? 0, reservedFor: a?.reservedFor ?? null, onOrder: r.m.itemId ? r.onOrder ?? 0 : null, uom: r.uom };
        });
      }),
  ]);
  const log = await db
    .select({ id: events.id, action: events.action, data: events.data, createdAt: events.createdAt, userName: users.name })
    .from(events)
    .leftJoin(users, eq(users.id, events.userId))
    .where(and(eq(events.orgId, ctx.orgId), eq(events.entity, "job"), eq(events.entityId, id)))
    .orderBy(desc(events.createdAt))
    .limit(200);
  const [children, parentRow] = await Promise.all([
    childrenOf(db, id),
    job.job.parentJobId ? db.select({ id: jobs.id, number: jobs.number, description: jobs.description }).from(jobs).where(eq(jobs.id, job.job.parentJobId)) : Promise.resolve([]),
  ]);
  const opEst = operations.reduce((a, o) => a + o.op.estimatedCost, 0);
  const opAct = operations.reduce((a, o) => a + o.op.actualCost, 0);
  const matEst = materials.reduce((a, m) => a + m.estimatedCost, 0);
  const matAct = materials.reduce((a, m) => a + m.issuedCost, 0);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const costs = { laborEstimate: r2(opEst), laborActual: r2(opAct), materialEstimate: r2(matEst), materialActual: r2(matAct) };
  const revenue = job.unitPrice != null ? Math.round(job.unitPrice * job.job.quantity * 100) / 100 : null;
  return {
    ...job.job,
    salesOrderId: job.salesOrderId,
    salesOrderNumber: job.salesOrderNumber,
    customerPo: job.customerPo,
    customerId: job.customerId,
    customerName: job.customerName,
    part: job.part?.partNumber ? job.part : null,
    revenue,
    costs,
    children,
    parent: parentRow[0] ?? null,
    log,
    operations: operations.map((o) => ({ ...o.op, workCenterCode: o.workCenterCode, workCenterName: o.workCenterName })),
    materials,
  };
}

/** The refusal for a move out of each status; {status} is the status asked for. */
const CANNOT_MOVE: Record<JobStatus, string> = {
  planned: "A planned job cannot move to {status}",
  released: "A released job cannot move to {status}",
  in_progress: "A in progress job cannot move to {status}",
  complete: "A complete job cannot move to {status}",
  closed: "A closed job cannot move to {status}",
  cancelled: "A cancelled job cannot move to {status}",
};

const JOB_FLOW: Record<JobStatus, JobStatus[]> = {
  planned: ["released", "cancelled"],
  released: ["planned", "in_progress", "cancelled"],
  in_progress: ["complete"],
  complete: ["in_progress", "closed"],
  closed: [],
  cancelled: [],
};

export async function setJobStatus(db: Db, ctx: Ctx, id: string, status: JobStatus) {
  requireRole(ctx, EDITORS);
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, id))).for("update");
    if (!job) throw notFound("Job");
    const from = job.status as JobStatus;
    if (!JOB_FLOW[from].includes(status)) throw conflict(CANNOT_MOVE[from], { status: status.replace("_", " ") });
    if (status === "released") {
      await assertOrderOpen(tx, ctx, job.salesOrderLineId, job.parentJobId);
      const ops = await tx.select({ id: jobOperations.id }).from(jobOperations).where(eq(jobOperations.jobId, id)).orderBy(asc(jobOperations.sequence));
      if (!ops.length) throw badRequest("Add at least one operation before releasing the job");
      // Piece jobs go to the floor too; the assembly's first step waits until they are done.
      await cascadeStatus(tx, ctx, id, "released");
      if (!(await openChildren(tx, id)).length) {
        await tx.update(jobOperations).set({ status: "ready" }).where(and(eq(jobOperations.id, ops[0]!.id), eq(jobOperations.status, "pending")));
      }
    }
    let completed: number | undefined;
    if (status === "complete") {
      // Finished on the floor only: every step done, and the good parts of the last step are what was made.
      const ops = await tx.select({ status: jobOperations.status, good: jobOperations.quantityGood }).from(jobOperations).where(eq(jobOperations.jobId, id)).orderBy(asc(jobOperations.sequence));
      const open = ops.filter((o) => o.status !== "done").length;
      if (open) throw conflict("{count} step(s) of this job are not finished. Complete them on the shop floor first.", { count: open });
      completed = ops.at(-1)?.good ?? 0;
    }
    if (status === "cancelled") {
      const kids = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.parentJobId, id));
      const { plannedNestFor } = await import("./nests.ts");
      const nest = await plannedNestFor(tx, { jobIds: [id, ...kids.map((k) => k.id)] });
      if (nest) throw conflict("This job is in nest {nest}: cancel the nest (or plan it without this job) first", { nest });
    }
    if (status === "planned" || status === "cancelled") await cascadeStatus(tx, ctx, id, status);
    if (status === "planned") {
      await tx.update(jobOperations).set({ status: "pending" }).where(and(eq(jobOperations.jobId, id), eq(jobOperations.status, "ready")));
    }
    // The release time sets the job's place in the queue for stock (material reservation).
    const released = status === "released" && from === "planned" ? { releasedAt: new Date() } : status === "planned" ? { releasedAt: null } : {};
    await tx.update(jobs).set({ status, ...released, ...(completed !== undefined ? { quantityCompleted: completed } : {}), updatedAt: new Date() }).where(eq(jobs.id, id));
    if (status === "released") await passPartsOn(tx, id);
    await logEvent(tx, ctx, "job", id, "status", { from, to: status });
    if (status === "complete") await onJobComplete(tx, ctx, id);
    await refreshOrderForJob(tx, ctx, id);
    return getJob(tx, ctx, id);
  });
}

export const jobUpdateSchema = z.object({
  priority: z.coerce.number().int().min(0).max(100).optional(),
  dueDate: z.iso.date().nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
});

export async function updateJob(db: Db, ctx: Ctx, id: string, input: z.infer<typeof jobUpdateSchema>) {
  requireRole(ctx, EDITORS);
  return db.transaction(async (tx) => {
    const [row] = await tx.update(jobs).set({ ...input, updatedAt: new Date() }).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, id))).returning();
    if (!row) throw notFound("Job");
    await logEvent(tx, ctx, "job", id, "updated", input);
    return getJob(tx, ctx, id);
  });
}
