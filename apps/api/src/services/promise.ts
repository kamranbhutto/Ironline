/**
 * Delivery promise for a quote: when could it ship if it were won now?
 *
 * Gathers what the jobs for these lines would contain (the same content createJobForOrderLine
 * and spawnChildren would give them: quote-line steps and materials, else the part's routing and
 * bill of materials, with pieces made in house as their own jobs), the stock, what open jobs
 * still need, open purchase orders, vendor lead times and the work centers' backlog, then
 * plans it with the pure functions in @ironline/shared (promise.ts).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { daysBetween, promiseMaterial, scheduleJobs, type MaterialPromise, type PromiseJob, type WorkCenterState } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import { bomLines, itemVendors, items, quoteLineMaterials, quoteLineOperations, quoteLines, quotes, routingOperations, stockLots, vendors, workCenters } from "../db/schema.ts";
import { notFound, today, type Ctx } from "../ctx.ts";
import { demandRows } from "./inventory.ts";
import { incomingRows } from "./purchasing.ts";

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const MAX_DEPTH = 5;

type Op = { workCenterId: string | null; setupHours: number; runHoursPerUnit: number };
type Mat = { kind: string; itemId: string | null; description: string; quantityPer: number; scrapPct: number; perLot: boolean };
type Need = { itemId: string; quantity: number };
/** A job as it would be made: its steps (hours), its bought materials and its made pieces. */
type Plan = { key: string; label: string; quantity: number; ops: { workCenterId: string | null; hours: number }[]; needs: Need[]; free: string[]; pieces: Plan[] };

async function routingOf(db: Db | Tx, ctx: Ctx, itemId: string): Promise<Op[]> {
  return db
    .select({ workCenterId: routingOperations.workCenterId, setupHours: routingOperations.setupHours, runHoursPerUnit: routingOperations.runHoursPerUnit })
    .from(routingOperations)
    .where(and(eq(routingOperations.orgId, ctx.orgId), eq(routingOperations.itemId, itemId)))
    .orderBy(asc(routingOperations.sequence));
}

async function bomOf(db: Db | Tx, ctx: Ctx, itemId: string) {
  return db
    .select({ itemId: bomLines.componentItemId, partNumber: items.partNumber, description: items.description, type: items.type, quantityPer: bomLines.quantityPer, scrapPct: bomLines.scrapPct })
    .from(bomLines)
    .innerJoin(items, eq(items.id, bomLines.componentItemId))
    .where(and(eq(bomLines.orgId, ctx.orgId), eq(bomLines.parentItemId, itemId)))
    .orderBy(asc(bomLines.sequence));
}

/** Build the plan of one job: steps, materials to have, and pieces made in house (as their own jobs). */
async function buildPlan(db: Db | Tx, ctx: Ctx, key: string, label: string, qty: number, ops: Op[], mats: (Mat & { type: string | null })[], seen: Set<string>, depth: number): Promise<Plan> {
  const plan: Plan = { key, label, quantity: qty, ops: ops.map((o) => ({ workCenterId: o.workCenterId, hours: r4(o.setupHours + o.runHoursPerUnit * qty) })), needs: [], free: [], pieces: [] };
  let n = 0;
  for (const m of mats) {
    if (!m.itemId) {
      if (m.kind === "material") plan.free.push(m.description);
      continue;
    }
    const made = m.type === "manufactured";
    // Same as the job will get: the order line's own job adds scrap to every material
    // (createJobForOrderLine); piece jobs add none to the pieces they use (buildFromItem).
    const scrap = m.kind === "material" && (depth === 0 || !made) ? 1 + m.scrapPct / 100 : 1;
    const quantity = m.perLot ? m.quantityPer : r4(m.quantityPer * qty * scrap);
    if (made && depth < MAX_DEPTH && !seen.has(m.itemId)) {
      n += 1;
      const [ops2, bom2] = await Promise.all([routingOf(db, ctx, m.itemId), bomOf(db, ctx, m.itemId)]);
      plan.pieces.push(
        await buildPlan(db, ctx, `${key}-${n}`, m.description, quantity, ops2, bom2.map((b) => ({ kind: b.type === "service" ? "service" : "material", itemId: b.itemId, description: `${b.partNumber} ${b.description}`, quantityPer: b.quantityPer, scrapPct: b.scrapPct, perLot: false, type: b.type })), new Set([...seen, m.itemId]), depth + 1),
      );
    } else plan.needs.push({ itemId: m.itemId, quantity });
  }
  return plan;
}

/** The plan for one quote line, from what the quote priced, else from the part. */
async function linePlan(db: Db | Tx, ctx: Ctx, line: { id: string; lineNo: number; description: string; quantity: number; itemId: string | null }) {
  let ops: Op[] = await db.select({ workCenterId: quoteLineOperations.workCenterId, setupHours: quoteLineOperations.setupHours, runHoursPerUnit: quoteLineOperations.runHoursPerUnit }).from(quoteLineOperations).where(eq(quoteLineOperations.quoteLineId, line.id)).orderBy(asc(quoteLineOperations.sequence));
  let mats: (Mat & { type: string | null })[] = await db
    .select({ kind: quoteLineMaterials.kind, itemId: quoteLineMaterials.itemId, description: quoteLineMaterials.description, quantityPer: quoteLineMaterials.quantityPer, scrapPct: quoteLineMaterials.scrapPct, perLot: quoteLineMaterials.perLot, type: items.type })
    .from(quoteLineMaterials)
    .leftJoin(items, eq(items.id, quoteLineMaterials.itemId))
    .where(eq(quoteLineMaterials.quoteLineId, line.id))
    .orderBy(asc(quoteLineMaterials.sequence));
  if (!ops.length && !mats.length && line.itemId) {
    ops = await routingOf(db, ctx, line.itemId);
    mats = (await bomOf(db, ctx, line.itemId)).map((b) => ({ kind: b.type === "service" ? "service" : "material", itemId: b.itemId, description: `${b.partNumber} ${b.description}`, quantityPer: b.quantityPer, scrapPct: b.scrapPct, perLot: false, type: b.type }));
  }
  return buildPlan(db, ctx, `L${line.lineNo}`, line.description, line.quantity, ops, mats, new Set(line.itemId ? [line.itemId] : []), 0);
}

const walk = (p: Plan, f: (p: Plan) => void) => (f(p), p.pieces.forEach((c) => walk(c, f)));

/**
 * When could these lines of a quote ship if the quote were won today? Lines default to all.
 * The answer explains itself: per material where it comes from, per step where and when.
 */
export async function quotePromise(db: Db | Tx, ctx: Ctx, quoteId: string, lineIds: string[] = []) {
  const [q] = await db.select({ id: quotes.id, leadTimeDays: quotes.leadTimeDays }).from(quotes).where(and(eq(quotes.orgId, ctx.orgId), eq(quotes.id, quoteId)));
  if (!q) throw notFound("Quote");
  const all = await db.select({ id: quoteLines.id, lineNo: quoteLines.lineNo, description: quoteLines.description, quantity: quoteLines.quantity, itemId: quoteLines.itemId }).from(quoteLines).where(eq(quoteLines.quoteId, quoteId)).orderBy(asc(quoteLines.lineNo));
  const lines = lineIds.length ? all.filter((l) => lineIds.includes(l.id)) : all;
  const now = today();
  const plans = await Promise.all(lines.map((l) => linePlan(db, ctx, l)));

  // Total need per material over every line and piece (they share the same stock).
  const need = new Map<string, number>();
  for (const p of plans) walk(p, (j) => j.needs.forEach((n) => need.set(n.itemId, r4((need.get(n.itemId) ?? 0) + n.quantity))));
  const ids = [...need.keys()];
  const [info, stock, demand, incoming, sellers] = ids.length
    ? await Promise.all([
        db.select({ id: items.id, partNumber: items.partNumber, description: items.description, uom: items.uom, type: items.type }).from(items).where(inArray(items.id, ids)),
        db.select({ itemId: stockLots.itemId, qty: sql<number>`sum(${stockLots.quantity})::float` }).from(stockLots).where(and(eq(stockLots.orgId, ctx.orgId), inArray(stockLots.itemId, ids), sql`${stockLots.quantity} > 0`)).groupBy(stockLots.itemId),
        demandRows(db, ctx, { itemIds: ids }),
        incomingRows(db, ctx, ids),
        db
          .select({ itemId: itemVendors.itemId, name: vendors.name, isPrimary: itemVendors.isPrimary, leadDays: itemVendors.leadDays, minOrder: itemVendors.minOrder })
          .from(itemVendors)
          .innerJoin(vendors, eq(vendors.id, itemVendors.vendorId))
          .where(and(eq(itemVendors.orgId, ctx.orgId), inArray(itemVendors.itemId, ids), eq(vendors.active, true))),
      ])
    : [[], [], [], [], []];
  const materials = ids.map((id) => {
    const it = info.find((x) => x.id === id)!;
    const vendor = sellers.find((s) => s.itemId === id && s.isPrimary) ?? sellers.find((s) => s.itemId === id) ?? null;
    const supply = {
      onHand: stock.find((s) => s.itemId === id)?.qty ?? 0,
      committed: r4(demand.filter((d) => d.itemId === id).reduce((a, d) => a + d.remaining, 0)),
      incoming: incoming.filter((x) => x.itemId === id).map((x) => ({ date: x.dueDate, quantity: x.remaining, label: x.poNumber, status: x.status })),
      leadDays: vendor?.leadDays ?? null,
      vendor: vendor?.name ?? null,
      minOrder: vendor?.minOrder ?? null,
    };
    const p: MaterialPromise = promiseMaterial(now, need.get(id)!, supply);
    // Orders the date relies on that are not firm: not sent yet, no due date, or already late.
    const uncertain = p.fromOrders
      .map((o) => incoming.find((x) => x.itemId === id && x.poNumber === o.label))
      .filter((x) => !!x && (x.status === "draft" || !x.dueDate || x.dueDate < now))
      .map((x) => ({ po: x!.poNumber, why: x!.status === "draft" ? "draft" : !x!.dueDate ? "no_date" : "late" }));
    return {
      uncertain, itemId: id, partNumber: it.partNumber, description: it.description, uom: it.uom, onHand: r4(supply.onHand), committed: supply.committed, vendor: supply.vendor, leadDays: supply.leadDays, ...p };
  });
  const ready = new Map(materials.map((m) => [m.itemId, m.readyDate]));

  // Work centers: hours a day and what is already waiting there (the schedule board's backlog).
  const wcs = await db.select({ id: workCenters.id, code: workCenters.code, kind: workCenters.kind, capacity: workCenters.capacityHoursPerDay }).from(workCenters).where(eq(workCenters.orgId, ctx.orgId));
  const backlog = await db.execute<{ wc: string; hours: number }>(sql`
    select o.work_center_id as wc, sum(greatest(o.setup_hours + o.run_hours_per_unit * j.quantity - o.actual_hours, 0))::float as hours
    from job_operations o join jobs j on j.id = o.job_id
    where o.org_id = ${ctx.orgId} and o.status in ('pending', 'ready', 'running') and j.status in ('planned', 'released', 'in_progress') and o.work_center_id is not null
    group by o.work_center_id`);
  const centers = new Map<string, WorkCenterState>(wcs.map((w) => [w.id, { capacity: w.kind === "outside" ? 0 : w.capacity, backlogHours: backlog.rows.find((b) => b.wc === w.id)?.hours ?? 0 }]));

  const toJob = (p: Plan): PromiseJob => ({
    key: p.key,
    ops: p.ops,
    materialReady: p.needs.reduce((a, n) => ((ready.get(n.itemId) ?? now) > a ? ready.get(n.itemId)! : a), now),
    pieces: p.pieces.map(toJob),
  });
  const s = scheduleJobs(now, plans.map(toJob), centers);
  const code = (id: string | null) => wcs.find((w) => w.id === id)?.code ?? null;
  const labels = new Map<string, string>();
  for (const p of plans) walk(p, (j) => labels.set(j.key, j.label));

  const outLines = lines.map((l, i) => {
    const p = plans[i]!;
    const keys: string[] = [];
    walk(p, (j) => keys.push(j.key));
    const itemIds = new Set<string>();
    const free: string[] = [];
    walk(p, (j) => (j.needs.forEach((n) => itemIds.add(n.itemId)), free.push(...j.free)));
    const shipDate = s.jobs[i]!.shipDate;
    return {
      quoteLineId: l.id,
      lineNo: l.lineNo,
      description: l.description,
      quantity: l.quantity,
      shipDate,
      materialReady: toJob(p).materialReady,
      materialItemIds: [...itemIds],
      untrackedMaterials: free,
      steps: s.steps.filter((st) => keys.includes(st.jobKey)).map((st) => ({ ...st, workCenterCode: code(st.workCenterId), forPiece: st.jobKey === p.key ? null : labels.get(st.jobKey) ?? null })),
      noSteps: !p.ops.length,
    };
  });
  const shipDate = outLines.reduce((a, l) => (l.shipDate > a ? l.shipDate : a), now);
  return {
    today: now,
    shipDate,
    leadDays: daysBetween(now, shipDate),
    quotedLeadDays: q.leadTimeDays,
    lines: outLines,
    materials,
    /** Things the date could not check: no vendor lead time, free-text materials, lines with no steps. */
    unchecked: {
      noVendor: materials.filter((m) => m.source === "unknown").map((m) => m.partNumber),
      uncertainOrders: materials.flatMap((m) => m.uncertain.map((u) => ({ ...u, part: m.partNumber }))),
      freeText: outLines.flatMap((l) => l.untrackedMaterials),
      noSteps: outLines.filter((l) => l.noSteps).map((l) => l.lineNo),
    },
  };
}
