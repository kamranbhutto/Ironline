/**
 * Nesting: lay sheet-metal parts from several jobs out on sheets of one material, cut on one
 * machine (see packages/shared/src/nesting.ts for the layout itself).
 *
 * Links:
 *  - A part needs a flat pattern (from its DXF or a plain blank size); the sheet material needs its
 *    full sheet size and a unit that is an area or a sheet count.
 *  - Candidates are open jobs with an unfinished step on the machine and a material line for that
 *    sheet. A job's parts already in a planned nest, or already cut, are not offered again.
 *  - Sheets come from stock lots: remnants first, then full sheets oldest first, then sheets still
 *    to buy. Sheets planned in one nest are kept for it and not offered to another.
 *  - Planning replaces the job's material estimate (bill of material × scrap) with what the nest
 *    really takes, so the buying plan and delivery dates see it. Cancelling undoes that.
 *  - Cutting issues each sheet to the jobs on it (through the job's material line, like any pick),
 *    saves the off-cut as a remnant lot, counts the parts good at the cut step (finishing it when
 *    the job's quantity is reached) and books the machine time to each job.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import DxfParser from "dxf-parser";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { areaToQty, DRAWING_UNITS, MAX_DXF_BYTES, MAX_NEST_PIECES, DxfReadError, flatRect, lineSheetArea, nestableUnit, nestParts, parseSheetSize, readFlat, type FlatPattern, type NestedSheet, type NestStock } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import { attachments, events, items, jobMaterials, jobOperations, jobs, nestLines, nests, stockLots, users, workCenters } from "../db/schema.ts";
import { badRequest, conflict, EDITORS, notFound, requireRole, type Ctx } from "../ctx.ts";
import { assertOwned, logEvent, nextNumber } from "./common.ts";
import { UPLOAD_DIR } from "./files.ts";
import { consumeForJob, postRemnantShare } from "./inventory.ts";
import { finishStep, refreshJobActual } from "./floor.ts";
import { earlierOpen, syncMade } from "./subjobs.ts";

const r4 = (n: number) => Math.round(n * 10000) / 10000;

// ── Part flat pattern and sheet size ────────────────────────────────────────

export const flatSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("dxf"), attachmentId: z.uuid(), units: z.enum(DRAWING_UNITS).nullable().optional() }),
  z.object({ source: z.literal("rect"), w: z.number().min(1).max(20000), h: z.number().min(1).max(20000) }),
  z.object({ source: z.literal("none") }),
]);

/** Set (or clear) the flat pattern a part is nested with. */
export async function setFlat(db: Db, ctx: Ctx, itemId: string, input: z.infer<typeof flatSchema>) {
  requireRole(ctx, EDITORS);
  const [item] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, itemId)));
  if (!item) throw notFound("Part");
  let flat: FlatPattern | null = null;
  if (input.source === "rect") flat = flatRect(input.w, input.h);
  if (input.source === "dxf") {
    const [file] = await db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.id, input.attachmentId)));
    if (!file || file.entity !== "item" || file.entityId !== itemId) throw notFound("Drawing");
    if (!/\.dxf$/i.test(file.fileName)) throw badRequest("Pick a DXF drawing: only DXF files hold a flat pattern");
    try {
      const path = join(UPLOAD_DIR, file.storageKey);
      if ((await stat(path)).size > MAX_DXF_BYTES) throw new DxfReadError("too_complex");
      flat = { ...readFlat(DxfParser, await readFile(path, "utf8"), input.units), attachmentId: file.id, fileName: file.fileName };
    } catch (e) {
      if (!(e instanceof DxfReadError)) throw badRequest("This DXF could not be read. Save it again from CAD as an ASCII DXF.");
      if (e.reason === "unsupported") throw badRequest("This DXF holds {types}, not cut lines. In CAD, export the flat pattern as lines and arcs.", { types: e.detail });
      throw badRequest(e.message);
    }
    if (!(flat.w >= 1 && flat.h >= 1) || flat.w > 20000 || flat.h > 20000) throw badRequest("This flat pattern is {w} × {h} mm: check the drawing's units", { w: Math.round(flat.w * 100) / 100, h: Math.round(flat.h * 100) / 100 });
  }
  await db.update(items).set({ flat: flat as Record<string, unknown> | null, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(items.id, itemId));
  return { flat };
}

export const sheetSchema = z.object({
  sheetL: z.number().positive().max(30000).nullable(),
  sheetW: z.number().positive().max(30000).nullable(),
  thickness: z.number().positive().max(500).nullable().optional(),
});

/** Set a material's full sheet size and thickness. */
export async function setSheet(db: Db, ctx: Ctx, itemId: string, input: z.infer<typeof sheetSchema>) {
  requireRole(ctx, [...EDITORS, "purchasing"]);
  if ((input.sheetL == null) !== (input.sheetW == null)) throw badRequest("Give both the length and the width of the sheet");
  const [l, w] = input.sheetL != null && input.sheetW != null ? [Math.max(input.sheetL, input.sheetW), Math.min(input.sheetL, input.sheetW)] : [null, null];
  const [row] = await db
    .update(items)
    .set({ sheetL: l, sheetW: w, thickness: input.thickness ?? null, updatedAt: new Date(), updatedBy: ctx.userId })
    .where(and(eq(items.orgId, ctx.orgId), eq(items.id, itemId)))
    .returning({ sheetL: items.sheetL, sheetW: items.sheetW, thickness: items.thickness });
  if (!row) throw notFound("Material");
  return row;
}

/**
 * How many of this part fit one full sheet of the sheet material in its bill of material, and what
 * that means per part, next to what the bill of material says. For quoting and costing.
 */
export async function sheetUsage(db: Db, ctx: Ctx, itemId: string) {
  const [part] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, itemId)));
  if (!part) throw notFound("Part");
  const flat = part.flat as FlatPattern | null;
  const res = await db.execute<{ id: string; part_number: string; description: string; uom: string; unit_cost: number; sheet_l: number | null; sheet_w: number | null; thickness: number | null; quantity_per: number; scrap_pct: number }>(sql`
    select i.id, i.part_number, i.description, i.uom, i.unit_cost::float, i.sheet_l::float, i.sheet_w::float, i.thickness::float, b.quantity_per::float, b.scrap_pct::float
    from bom_lines b join items i on i.id = b.component_item_id
    where b.parent_item_id = ${itemId} and i.type = 'material' order by b.sequence`);
  return res.rows.map((m) => {
    const ready = !!flat && m.sheet_l != null && m.sheet_w != null && nestableUnit(m.uom);
    let perSheet: number | null = null, perPart: number | null = null;
    if (ready) {
      const r = nestParts([{ key: "p", w: flat!.w, h: flat!.h, qty: 5000 }], [{ key: "s", l: m.sheet_l!, w: m.sheet_w!, count: 1, remnant: false, lotId: null }]);
      perSheet = r.sheets[0]?.placements.length ?? 0;
      perPart = perSheet ? areaToQty((m.sheet_l! * m.sheet_w!) / perSheet, m.uom, m.sheet_l! * m.sheet_w!) : null;
    }
    return {
      materialId: m.id, partNumber: m.part_number, description: m.description, uom: m.uom, unitCost: m.unit_cost,
      sheetL: m.sheet_l, sheetW: m.sheet_w, thickness: m.thickness, nestable: nestableUnit(m.uom),
      bomPerPart: r4(m.quantity_per * (1 + m.scrap_pct / 100)), perSheet, perPart: perPart == null ? null : r4(perPart),
    };
  });
}

// ── Candidates ──────────────────────────────────────────────────────────────

type Candidate = {
  jobId: string; jobNumber: string; jobStatus: string; dueDate: string | null; jobQuantity: number;
  itemId: string | null; partNumber: string | null; description: string; flat: FlatPattern | null;
  opId: string; opSequence: number; setupHours: number; runHoursPerUnit: number; opGood: number;
  materialId: string; required: number; nestDeltas: number; inNests: number; remaining: number;
};

async function candidates(db: Db | Tx, ctx: Ctx, itemId: string, workCenterId: string, exceptNest?: string): Promise<Candidate[]> {
  const res = await db.execute<Record<string, unknown>>(sql`
    select distinct on (j.id) j.id as job_id, j.number, j.status, j.due_date::text, j.quantity::float as job_qty,
      j.item_id, i.part_number, coalesce(i.description, j.description) as description, i.flat,
      o.id as op_id, o.sequence, o.setup_hours::float, o.run_hours_per_unit::float, o.quantity_good::float as op_good,
      m.id as mat_id, m.quantity_required::float as required,
      coalesce((select sum(nl.required_delta) from nest_lines nl join nests n on n.id = nl.nest_id
        where nl.job_material_id = m.id and n.status in ('planned', 'cut') ${exceptNest ? sql`and n.id <> ${exceptNest}` : sql``}), 0)::float as nest_deltas,
      coalesce((select sum(nl.quantity) from nest_lines nl join nests n on n.id = nl.nest_id
        where nl.job_operation_id = o.id and n.status = 'planned' ${exceptNest ? sql`and n.id <> ${exceptNest}` : sql``}), 0)::float as in_nests
    from jobs j
    join job_operations o on o.job_id = j.id and o.status <> 'done' and o.work_center_id = ${workCenterId}
    join job_materials m on m.job_id = j.id and m.kind = 'material' and m.item_id = ${itemId}
    left join items i on i.id = j.item_id
    where j.org_id = ${ctx.orgId} and j.status in ('planned', 'released', 'in_progress')
    order by j.id, o.sequence, m.sequence`);
  return res.rows
    .map((r) => {
      const remaining = r4(Math.max(0, (r.job_qty as number) - (r.op_good as number) - (r.in_nests as number)));
      return {
        jobId: r.job_id as string, jobNumber: r.number as string, jobStatus: r.status as string, dueDate: (r.due_date as string) ?? null,
        jobQuantity: r.job_qty as number, itemId: (r.item_id as string) ?? null, partNumber: (r.part_number as string) ?? null,
        description: r.description as string, flat: (r.flat as FlatPattern) ?? null, opId: r.op_id as string, opSequence: r.sequence as number,
        setupHours: r.setup_hours as number, runHoursPerUnit: r.run_hours_per_unit as number, opGood: r.op_good as number,
        materialId: r.mat_id as string, required: r.required as number, nestDeltas: r.nest_deltas as number, inNests: r.in_nests as number, remaining,
      };
    })
    .filter((c) => c.remaining > 0)
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.jobNumber.localeCompare(b.jobNumber));
}

/**
 * What is waiting to be nested: for each sheet material and the machine of the job's first step,
 * how many open jobs and parts (a job whose parts are all in planned nests is not waiting). With a material and a machine: the jobs themselves.
 */
export async function nestCandidates(db: Db, ctx: Ctx, opts: { itemId?: string; workCenterId?: string }) {
  if (opts.itemId && opts.workCenterId) {
    const [material] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, opts.itemId)));
    const [wc] = await db.select().from(workCenters).where(and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.id, opts.workCenterId)));
    if (!material) throw notFound("Material");
    if (!wc) throw notFound("Work center");
    return {
      material: { id: material.id, partNumber: material.partNumber, description: material.description, uom: material.uom, unitCost: material.unitCost, sheetL: material.sheetL, sheetW: material.sheetW, thickness: material.thickness, nestable: nestableUnit(material.uom) },
      workCenter: { id: wc.id, code: wc.code, name: wc.name },
      jobs: await candidates(db, ctx, opts.itemId, opts.workCenterId),
    };
  }
  // Sheet materials (a sheet size is set) on open jobs, grouped by the machine of the step that
  // comes first among the job's unfinished steps.
  const res = await db.execute<Record<string, unknown>>(sql`
    with first_op as (
      select distinct on (o.job_id) o.job_id, o.id, o.work_center_id, o.quantity_good
      from job_operations o where o.org_id = ${ctx.orgId} and o.status <> 'done' order by o.job_id, o.sequence)
    select i.id as item_id, i.part_number, i.description, i.uom, i.sheet_l::float, i.sheet_w::float, i.thickness::float,
      w.id as wc_id, w.code as wc_code, w.name as wc_name,
      count(distinct j.id)::int as jobs,
      sum(waiting.parts)::float as parts,
      count(distinct j.id) filter (where p.flat is null)::int as no_flat,
      min(j.due_date)::text as first_due
    from jobs j
    join first_op f on f.job_id = j.id
    join work_centers w on w.id = f.work_center_id
    join job_materials m on m.job_id = j.id and m.kind = 'material'
    join items i on i.id = m.item_id and i.sheet_l is not null
    left join items p on p.id = j.item_id
    cross join lateral (select j.quantity - f.quantity_good - coalesce((select sum(nl.quantity) from nest_lines nl join nests n on n.id = nl.nest_id where nl.job_operation_id = f.id and n.status = 'planned'), 0) as parts) waiting
    where j.org_id = ${ctx.orgId} and j.status in ('planned', 'released', 'in_progress') and waiting.parts > 0
    group by i.id, w.id
    order by min(j.due_date) nulls last, i.part_number`);
  const groups = res.rows
    .filter((r) => (r.parts as number) > 0)
    .map((r) => ({
      itemId: r.item_id as string, partNumber: r.part_number as string, description: r.description as string, uom: r.uom as string,
      sheetL: r.sheet_l as number, sheetW: r.sheet_w as number, thickness: (r.thickness as number) ?? null,
      workCenterId: r.wc_id as string, workCenterCode: r.wc_code as string, workCenterName: r.wc_name as string,
      jobs: r.jobs as number, parts: r4(r.parts as number), noFlat: r.no_flat as number, firstDue: (r.first_due as string) ?? null,
    }));
  const sheetMaterials = await db
    .select({ id: items.id, partNumber: items.partNumber, description: items.description, uom: items.uom, sheetL: items.sheetL, sheetW: items.sheetW, thickness: items.thickness })
    .from(items)
    .where(and(eq(items.orgId, ctx.orgId), eq(items.type, "material"), eq(items.active, true)))
    .orderBy(asc(items.partNumber));
  return { groups, materials: sheetMaterials };
}

// ── Planning ────────────────────────────────────────────────────────────────

export const nestSchema = z.object({
  itemId: z.uuid(),
  workCenterId: z.uuid(),
  lines: z.array(z.object({ jobId: z.uuid(), quantity: z.number().positive().max(1e6) })).min(1).max(300),
  gap: z.number().min(0).max(100).default(5),
  margin: z.number().min(0).max(200).default(10),
  keepOffcuts: z.boolean().default(true),
  useRemnants: z.boolean().default(true),
  notes: z.string().trim().max(2000).nullable().optional(),
});
type NestInput = z.infer<typeof nestSchema>;

type LotRow = { id: string; lot_number: string; quantity: number; unit_cost: number; remnant: boolean; sheet_l: number | null; sheet_w: number | null; dimensions: string | null; received_at: string };

/** Sheets each lot holds, after what other planned nests keep. */
async function sheetStock(db: Db | Tx, ctx: Ctx, material: typeof items.$inferSelect, exceptNest?: string, lock = false) {
  const fullL = material.sheetL!, fullW = material.sheetW!, fullArea = fullL * fullW;
  const lots = (await db.execute<LotRow>(sql`
    select id, lot_number, quantity::float, unit_cost::float, remnant, sheet_l::float, sheet_w::float, dimensions, received_at::text
    from stock_lots where org_id = ${ctx.orgId} and item_id = ${material.id} and quantity > 0
    order by received_at, lot_number ${lock ? sql`for update` : sql``}`)).rows;
  const held = new Map<string, number>();
  const planned = await db
    .select({ id: nests.id, layout: nests.layout })
    .from(nests)
    .where(and(eq(nests.orgId, ctx.orgId), eq(nests.itemId, material.id), eq(nests.status, "planned")));
  for (const n of planned) {
    if (n.id === exceptNest) continue;
    for (const s of n.layout as unknown as NestedSheet[]) if (s.lotId) held.set(s.lotId, (held.get(s.lotId) ?? 0) + 1);
  }
  return lots.map((lot) => {
    const size = lot.sheet_l && lot.sheet_w ? [Math.max(lot.sheet_l, lot.sheet_w), Math.min(lot.sheet_l, lot.sheet_w)] : lot.remnant ? parseSheetSize(lot.dimensions) : [fullL, fullW];
    const l = size?.[0] ?? 0, w = size?.[1] ?? 0;
    // A remnant is one piece; a full lot holds as many whole sheets as its quantity covers.
    const one = areaToQty(l * w, material.uom, fullArea) ?? 0;
    const count = !size ? 0 : lot.remnant ? (lot.quantity + 1e-6 >= one * 0.98 ? 1 : 0) : one > 0 ? Math.floor(lot.quantity / one + 1e-6) : 0;
    return { lot, l, w, one, free: Math.max(0, count - (held.get(lot.id) ?? 0)) };
  });
}

async function loadMaterial(db: Db | Tx, ctx: Ctx, itemId: string) {
  const [m] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.id, itemId)));
  if (!m) throw notFound("Material");
  if (!nestableUnit(m.uom)) throw badRequest("{part} is stocked in {unit}. Nesting needs sheets counted as sheets or as an area (sheet, m², sq ft): change the material's unit first.", { part: m.partNumber, unit: m.uom });
  if (!m.sheetL || !m.sheetW) throw badRequest("Set the full sheet size of {part} first (Parts → {part} → Sheet)", { part: m.partNumber });
  return m;
}

async function plan(db: Db | Tx, ctx: Ctx, input: NestInput, exceptNest?: string) {
  const material = await loadMaterial(db, ctx, input.itemId);
  await assertOwned(db, workCenters, [input.workCenterId], ctx.orgId, "work center");
  const fullArea = material.sheetL! * material.sheetW!;
  const cands = new Map((await candidates(db, ctx, input.itemId, input.workCenterId, exceptNest)).map((c) => [c.jobId, c]));
  const seen = new Set<string>();
  const lines = input.lines.map((l) => {
    const c = cands.get(l.jobId);
    if (!c) throw conflict("A job in this nest no longer has a step on this machine that uses this sheet, or all its parts are already nested");
    if (seen.has(l.jobId)) throw badRequest("Each job can only be listed once");
    seen.add(l.jobId);
    if (!c.flat) throw badRequest("{part} has no flat pattern yet: open the part and pick its DXF, or give its blank size", { part: c.partNumber ?? c.description });
    if (l.quantity > c.remaining + 1e-9) throw conflict("{job} has only {n} parts left to nest", { job: c.jobNumber, n: c.remaining });
    return { ...c, quantity: l.quantity };
  });

  const pieces = lines.reduce((a, l) => a + Math.round(l.quantity), 0);
  if (pieces > MAX_NEST_PIECES) throw badRequest("At most {max} parts in one nest: split them into several nests", { max: MAX_NEST_PIECES });
  const tiny = lines.find((l) => !(l.flat!.w >= 1 && l.flat!.h >= 1));
  if (tiny) throw badRequest("The flat pattern of {part} is smaller than 1 mm: check the DXF's units", { part: tiny.partNumber ?? tiny.description });

  const lots = await sheetStock(db, ctx, material, exceptNest);
  const stock: NestStock[] = [
    ...(input.useRemnants ? lots.filter((x) => x.lot.remnant && x.free > 0).sort((a, b) => a.l * a.w - b.l * b.w) : []),
    ...lots.filter((x) => !x.lot.remnant && x.free > 0),
  ].map((x) => ({ key: x.lot.id, l: x.l, w: x.w, count: x.free, remnant: x.lot.remnant, lotId: x.lot.id }));
  stock.push({ key: "buy", l: material.sheetL!, w: material.sheetW!, count: Infinity, remnant: false, lotId: null });

  const result = nestParts(
    lines.map((l) => ({ key: l.jobId, w: l.flat!.w, h: l.flat!.h, qty: l.quantity })),
    stock,
    { gap: input.gap, margin: input.margin },
  );
  if (result.tooBig.length) {
    const big = lines.find((l) => result.tooBig.includes(l.jobId))!;
    throw badRequest("{part} ({w} × {h} mm) does not fit on a {l} × {sw} mm sheet", { part: big.partNumber ?? big.description, w: big.flat!.w, h: big.flat!.h, l: material.sheetL!, sw: material.sheetW! });
  }
  if (!input.keepOffcuts) for (const s of result.sheets) s.offcut = null;
  const shares = lineSheetArea(result.sheets, input.keepOffcuts);
  // To plan buying, a sheet still to buy counts whole: its off-cut only exists once it is cut.
  const needs = lineSheetArea(result.sheets.map((s) => (s.lotId ? s : { ...s, offcut: null })), input.keepOffcuts);
  const used = result.sheets.reduce((a, s) => a + s.l * s.w - (s.offcut ? s.offcut.l * s.offcut.w : 0), 0);
  const net = lines.reduce((a, l) => a + l.flat!.area * l.quantity, 0);
  const setup = Math.max(0, ...lines.map((l) => l.setupHours));
  const boxArea = lines.reduce((a, l) => a + l.flat!.w * l.flat!.h * l.quantity, 0);
  const lotCost = new Map(lots.map((x) => [x.lot.id, x.lot.unit_cost]));
  const sheetCost = (s: NestedSheet) => {
    const q = areaToQty(s.l * s.w - (s.offcut ? s.offcut.l * s.offcut.w : 0), material.uom, fullArea) ?? 0;
    return q * (s.lotId ? lotCost.get(s.lotId) ?? material.unitCost : material.unitCost);
  };
  const out = lines.map((l) => {
    const area = shares.get(l.jobId) ?? 0;
    const sheetQty = r4(areaToQty(area, material.uom, fullArea) ?? 0);
    const needQty = r4(areaToQty(needs.get(l.jobId) ?? 0, material.uom, fullArea) ?? 0);
    const hours = r4(setup * ((l.flat!.w * l.flat!.h * l.quantity) / boxArea) + l.runHoursPerUnit * l.quantity);
    // The bill-of-material rate per part, from the line as it was before any nest changed it.
    const ratePerPart = l.jobQuantity > 0 ? Math.max(0, l.required - l.nestDeltas) / l.jobQuantity : 0;
    return {
      jobId: l.jobId, jobNumber: l.jobNumber, jobStatus: l.jobStatus, dueDate: l.dueDate, partNumber: l.partNumber, description: l.description,
      itemId: l.itemId, opId: l.opId, opSequence: l.opSequence, materialId: l.materialId, quantity: l.quantity, remaining: l.remaining,
      flat: l.flat!, sheetQty, needQty, hours, estimateQty: r4(ratePerPart * l.quantity),
    };
  });
  const lotNumbers = new Map(lots.map((x) => [x.lot.id, x.lot.lot_number]));
  return {
    material: { id: material.id, partNumber: material.partNumber, description: material.description, uom: material.uom, sheetL: material.sheetL!, sheetW: material.sheetW!, thickness: material.thickness },
    layout: result.sheets,
    lines: out,
    summary: {
      sheets: result.sheets.length,
      fromStock: result.sheets.filter((s) => s.lotId && !s.remnant).length,
      remnants: result.sheets.filter((s) => s.remnant).length,
      toBuy: result.sheets.filter((s) => !s.lotId).length,
      offcuts: result.sheets.filter((s) => s.offcut).map((s) => s.offcut!),
      yieldPct: used > 0 ? r4((net / used) * 100) : 0,
      material: r4(out.reduce((a, l) => a + l.sheetQty, 0)),
      materialCost: r4(result.sheets.reduce((a, s) => a + sheetCost(s), 0)),
      estimate: r4(out.reduce((a, l) => a + l.estimateQty, 0)),
      hours: r4(setup + lines.reduce((a, l) => a + l.runHoursPerUnit * l.quantity, 0)),
      cut: r4(lines.reduce((a, l) => a + l.flat!.cut * l.quantity, 0)),
      pierces: lines.reduce((a, l) => a + l.flat!.pierces * l.quantity, 0),
      parts: lines.reduce((a, l) => a + l.quantity, 0),
    },
    lots: Object.fromEntries(lotNumbers),
  };
}

/** Lay the parts out without saving: the preview while choosing jobs. */
export async function previewNest(db: Db, ctx: Ctx, input: NestInput) {
  requireRole(ctx, EDITORS);
  return plan(db, ctx, input);
}

/** Save a nest and put what it really takes in place of the jobs' material estimate. */
export async function createNest(db: Db, ctx: Ctx, input: NestInput) {
  requireRole(ctx, EDITORS);
  return db.transaction(async (tx) => {
    // One planner at a time per material, so two nests cannot take the same sheets.
    await tx.execute(sql`select id from items where id = ${input.itemId} for update`);
    await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.orgId, ctx.orgId), inArray(jobs.id, input.lines.map((l) => l.jobId)))).for("update");
    const p = await plan(tx, ctx, input);
    const number = await nextNumber(tx, ctx.orgId, "nest");
    const [nest] = await tx
      .insert(nests)
      .values({
        orgId: ctx.orgId, number, itemId: input.itemId, workCenterId: input.workCenterId, gap: input.gap, margin: input.margin,
        keepOffcuts: input.keepOffcuts, layout: p.layout as unknown as Record<string, unknown>[], sheets: p.summary.sheets,
        yieldPct: p.summary.yieldPct, estimatedHours: p.summary.hours, notes: input.notes || null, createdBy: ctx.userId,
      })
      .returning();
    for (const l of p.lines) {
      // The job's estimate for these parts (bill of material × scrap) gives way to the nest's figure.
      const delta = r4(l.needQty - l.estimateQty);
      await tx.insert(nestLines).values({ orgId: ctx.orgId, nestId: nest!.id, jobId: l.jobId, jobOperationId: l.opId, jobMaterialId: l.materialId, quantity: l.quantity, sheetQty: l.sheetQty, requiredDelta: delta, hours: l.hours });
      await tx.update(jobMaterials).set({ quantityRequired: sql`greatest(0, round((${jobMaterials.quantityRequired} + ${delta})::numeric, 4))` }).where(eq(jobMaterials.id, l.materialId));
      await logEvent(tx, ctx, "job", l.jobId, "nested", { nest: number, quantity: l.quantity, sheet: l.sheetQty, material: p.material.partNumber });
    }
    await logEvent(tx, ctx, "nest", nest!.id, "created", { sheets: p.summary.sheets, toBuy: p.summary.toBuy, yield: p.summary.yieldPct });
    return nest!;
  });
}

// ── Reading ─────────────────────────────────────────────────────────────────

export async function listNests(db: Db, ctx: Ctx, opts: { status?: string } = {}) {
  return db
    .select({
      id: nests.id, number: nests.number, status: nests.status, sheets: nests.sheets, yieldPct: nests.yieldPct, estimatedHours: nests.estimatedHours,
      createdAt: nests.createdAt, cutAt: nests.cutAt, partNumber: items.partNumber, materialDescription: items.description,
      workCenterName: workCenters.name, workCenterCode: workCenters.code,
      jobs: sql<number>`(select count(*)::int from nest_lines nl where nl.nest_id = ${nests.id})`,
      parts: sql<number>`(select coalesce(sum(nl.quantity), 0)::float from nest_lines nl where nl.nest_id = ${nests.id})`,
      toBuy: sql<number>`(select count(*)::int from jsonb_array_elements(${nests.layout}) s where s->>'lotId' is null)`,
    })
    .from(nests)
    .innerJoin(items, eq(items.id, nests.itemId))
    .innerJoin(workCenters, eq(workCenters.id, nests.workCenterId))
    .where(and(eq(nests.orgId, ctx.orgId), opts.status ? eq(nests.status, opts.status) : undefined))
    .orderBy(desc(nests.createdAt))
    .limit(300);
}

export async function getNest(db: Db | Tx, ctx: Ctx, id: string) {
  const [row] = await db
    .select({ nest: nests, material: items, wc: workCenters, by: users.name })
    .from(nests)
    .innerJoin(items, eq(items.id, nests.itemId))
    .innerJoin(workCenters, eq(workCenters.id, nests.workCenterId))
    .leftJoin(users, eq(users.id, nests.createdBy))
    .where(and(eq(nests.orgId, ctx.orgId), eq(nests.id, id)));
  if (!row) throw notFound("Nest");
  const lines = await db.execute<Record<string, unknown>>(sql`
    select nl.id, nl.job_id, nl.quantity::float, nl.sheet_qty::float, nl.required_delta::float, nl.hours::float,
      j.number as job_number, j.status as job_status, j.due_date::text, j.quantity::float as job_quantity,
      i.id as item_id, i.part_number, coalesce(i.description, j.description) as description, i.flat,
      o.sequence as op_sequence, o.status as op_status, o.quantity_good::float as op_good
    from nest_lines nl
    join jobs j on j.id = nl.job_id
    join job_operations o on o.id = nl.job_operation_id
    left join items i on i.id = j.item_id
    where nl.nest_id = ${id}
    order by j.due_date nulls last, j.number`);
  const layout = row.nest.layout as unknown as (NestedSheet & { lotNumber?: string; remnantLot?: string })[];
  const lotIds = [...new Set(layout.map((s) => s.lotId).filter((x): x is string => !!x))];
  const lots = lotIds.length ? await db.select({ id: stockLots.id, lotNumber: stockLots.lotNumber, quantity: stockLots.quantity, unitCost: stockLots.unitCost }).from(stockLots).where(inArray(stockLots.id, lotIds)) : [];
  const m0 = row.material;
  const fullArea = (m0.sheetL ?? 0) * (m0.sheetW ?? 0);
  // Sheet cost at each sheet's lot cost (the material's unit cost for sheets still to buy).
  const materialCost = layout.reduce((a, s) => {
    const q = areaToQty(s.l * s.w - (s.offcut ? s.offcut.l * s.offcut.w : 0), m0.uom, fullArea) ?? 0;
    return a + q * (lots.find((l) => l.id === s.lotId)?.unitCost ?? m0.unitCost);
  }, 0);
  const log = await db
    .select({ id: events.id, action: events.action, data: events.data, at: events.createdAt, user: users.name })
    .from(events)
    .leftJoin(users, eq(users.id, events.userId))
    .where(and(eq(events.orgId, ctx.orgId), eq(events.entity, "nest"), eq(events.entityId, id)))
    .orderBy(desc(events.createdAt));
  const m = row.material;
  return {
    ...row.nest,
    materialCost: r4(materialCost),
    createdByName: row.by,
    material: { id: m.id, partNumber: m.partNumber, description: m.description, uom: m.uom, unitCost: m.unitCost, sheetL: m.sheetL, sheetW: m.sheetW, thickness: m.thickness },
    workCenter: { id: row.wc.id, code: row.wc.code, name: row.wc.name, hourlyRate: row.wc.hourlyRate },
    layout,
    lines: lines.rows.map((r) => ({
      id: r.id as string, jobId: r.job_id as string, jobNumber: r.job_number as string, jobStatus: r.job_status as string, dueDate: (r.due_date as string) ?? null,
      jobQuantity: r.job_quantity as number, itemId: (r.item_id as string) ?? null, partNumber: (r.part_number as string) ?? null, description: r.description as string,
      flat: (r.flat as FlatPattern) ?? null, quantity: r.quantity as number, sheetQty: r.sheet_qty as number, requiredDelta: r.required_delta as number, hours: r.hours as number,
      opSequence: r.op_sequence as number, opStatus: r.op_status as string, opGood: r.op_good as number,
    })),
    lots: Object.fromEntries(lots.map((l) => [l.id, l])),
    log,
  };
}

// ── Cutting and cancelling ──────────────────────────────────────────────────

export const cutSchema = z.object({
  /** Machine hours to book; empty = the estimate. 0 when operators clocked the time themselves. */
  hours: z.number().min(0).max(10000).nullable().optional(),
});

/**
 * The nest has been cut: issue each sheet to the jobs on it, keep the off-cuts as remnant lots,
 * count the parts good at each job's cut step and book the machine time.
 */
export async function cutNest(db: Db, ctx: Ctx, id: string, input: z.infer<typeof cutSchema>) {
  requireRole(ctx, [...EDITORS, "operator"]);
  return db.transaction(async (tx) => {
    const [nest] = await tx.select().from(nests).where(and(eq(nests.orgId, ctx.orgId), eq(nests.id, id))).for("update");
    if (!nest) throw notFound("Nest");
    if (nest.status !== "planned") throw conflict(nest.status === "cut" ? "This nest has already been cut" : "This nest was cancelled");
    const material = await loadMaterial(tx, ctx, nest.itemId);
    const fullArea = material.sheetL! * material.sheetW!;
    const lines = await tx.select().from(nestLines).where(eq(nestLines.nestId, id));
    const jobRows = await tx.select().from(jobs).where(inArray(jobs.id, lines.map((l) => l.jobId))).for("update");
    const opRows = await tx.select().from(jobOperations).where(inArray(jobOperations.id, lines.map((l) => l.jobOperationId)));
    const matRows = await tx.select().from(jobMaterials).where(inArray(jobMaterials.id, lines.map((l) => l.jobMaterialId))).for("update");
    const jobOf = new Map(jobRows.map((j) => [j.id, j]));
    const opOf = new Map(opRows.map((o) => [o.id, o]));
    const matOf = new Map(matRows.map((m) => [m.id, m]));
    for (const l of lines) {
      const j = jobOf.get(l.jobId)!, o = opOf.get(l.jobOperationId)!;
      if (!["released", "in_progress"].includes(j.status)) throw conflict("Release {job} before cutting this nest", { job: j.number });
      if (o.status === "done") throw conflict("Step {step} of {job} is already complete, so its parts cannot be counted again. Cancel this nest and plan a new one.", { step: o.sequence, job: j.number });
      if (o.status === "pending") throw conflict("Step {step} of {job} is not ready yet: the steps or pieces before it are not finished", { step: o.sequence, job: j.number });
      if (await earlierOpen(tx, o)) throw conflict("Step {step} of {job} is not ready yet: the steps or pieces before it are not finished", { step: o.sequence, job: j.number });
    }

    const layout = nest.layout as unknown as (NestedSheet & { lotNumber?: string; remnantLot?: string })[];
    // What planning put on each job's material line (sheets still to buy counted whole), so the
    // line can be set to what is really issued once cut.
    const plannedNeed = lineSheetArea(layout.map((s) => (s.lotId ? s : { ...s, offcut: null })), nest.keepOffcuts);

    // Give every sheet a lot: the one planned if it still holds a sheet, else any full lot of the
    // same size with a free sheet (oldest first).
    const stock = await sheetStock(tx, ctx, material, id, true);
    const left = new Map(stock.map((x) => [x.lot.id, x.free]));
    const same = (a: { l: number; w: number }, b: { l: number; w: number }) => Math.abs(a.l - b.l) < 1 && Math.abs(a.w - b.w) < 1;
    let missing = 0;
    for (const s of layout) {
      const planned = s.lotId ? stock.find((x) => x.lot.id === s.lotId) : undefined;
      if (planned && (left.get(planned.lot.id) ?? 0) > 0 && same(planned, s)) {
        left.set(planned.lot.id, left.get(planned.lot.id)! - 1);
        continue;
      }
      const other = stock.find((x) => !x.lot.remnant && (left.get(x.lot.id) ?? 0) > 0 && same(x, s));
      if (other) {
        s.lotId = other.lot.id;
        left.set(other.lot.id, left.get(other.lot.id)! - 1);
      } else {
        s.lotId = null;
        missing++;
      }
    }
    if (missing) throw conflict("{n} sheet(s) of {part} for this nest are not in stock. Receive them first (Purchasing or Inventory), then cut the nest.", { n: missing, part: material.partNumber });

    const lineOf = new Map(lines.map((l) => [l.jobId, l]));
    const issued = new Map<string, { qty: number; cost: number }>();
    const add = (mid: string, qty: number, cost: number) => {
      const cur = issued.get(mid) ?? { qty: 0, cost: 0 };
      issued.set(mid, { qty: cur.qty + qty, cost: cur.cost + cost });
    };
    const remnantLots: string[] = [];
    for (const s of layout) {
      const lot = stock.find((x) => x.lot.id === s.lotId)!;
      const take = lot.lot.remnant ? lot.lot.quantity : lot.one;
      // Each line's share of this sheet, by its parts' area; the last line takes what rounding leaves.
      const byLine = new Map<string, number>();
      for (const p of s.placements) byLine.set(p.key, (byLine.get(p.key) ?? 0) + p.w * p.h);
      const entries = [...byLine];
      let given = 0, offGiven = 0;
      const offQty = s.offcut ? r4(areaToQty(s.offcut.l * s.offcut.w, material.uom, fullArea) ?? 0) : 0;
      const shares = entries.map(([jobId, area], i) => {
        const last = i === entries.length - 1;
        const qty = last ? r4(take - given) : r4((take * area) / s.partArea);
        const off = last ? r4(offQty - offGiven) : r4((offQty * area) / s.partArea);
        given = r4(given + qty);
        offGiven = r4(offGiven + off);
        return { line: lineOf.get(jobId)!, qty, off };
      });
      for (const sh of shares) {
        const m = matOf.get(sh.line.jobMaterialId)!;
        const cost = await consumeForJob(tx, ctx, m, sh.qty, { lotId: lot.lot.id });
        add(m.id, sh.qty, cost);
      }
      s.lotNumber = lot.lot.lot_number;
      if (s.offcut && offQty > 0) {
        const lotNumber = await nextNumber(tx, ctx.orgId, "lot");
        const [parent] = await tx.select().from(stockLots).where(eq(stockLots.id, lot.lot.id));
        const [rem] = await tx
          .insert(stockLots)
          .values({
            orgId: ctx.orgId, itemId: material.id, locationId: parent!.locationId, lotNumber,
            dimensions: `${Math.round(s.offcut.l)} x ${Math.round(s.offcut.w)} mm`, sheetL: s.offcut.l, sheetW: s.offcut.w,
            heatNumber: parent!.heatNumber, supplier: parent!.supplier, quantity: offQty, unitCost: lot.lot.unit_cost,
            remnant: true, parentLotId: lot.lot.id, createdBy: ctx.userId,
          })
          .returning();
        for (const sh of shares) {
          if (sh.off <= 0) continue;
          const m = matOf.get(sh.line.jobMaterialId)!;
          await postRemnantShare(tx, ctx, { itemId: material.id, lotId: rem!.id, quantity: sh.off, unitCost: lot.lot.unit_cost, jobId: m.jobId, jobMaterialId: m.id });
          add(m.id, -sh.off, -sh.off * lot.lot.unit_cost);
        }
        s.remnantLot = lotNumber;
        remnantLots.push(lotNumber);
      }
    }
    for (const [mid, v] of issued) {
      // The line now needs what was really issued, not the planned figure: no false demand for
      // the off-cut of a sheet that was still to buy when planned.
      const line = lines.find((l) => l.jobMaterialId === mid)!;
      const need = r4(areaToQty(plannedNeed.get(line.jobId) ?? 0, material.uom, fullArea) ?? 0);
      const fix = r4(v.qty - need);
      await tx
        .update(jobMaterials)
        .set({
          quantityIssued: sql`round((${jobMaterials.quantityIssued} + ${r4(v.qty)})::numeric, 4)`,
          issuedCost: sql`greatest(0, round((${jobMaterials.issuedCost} + ${r4(v.cost)})::numeric, 4))`,
          quantityRequired: sql`greatest(0, round((${jobMaterials.quantityRequired} + ${fix})::numeric, 4))`,
        })
        .where(eq(jobMaterials.id, mid));
      if (fix) await tx.update(nestLines).set({ requiredDelta: r4(line.requiredDelta + fix) }).where(eq(nestLines.id, line.id));
    }

    // Parts and machine time at each job's cut step.
    const est = nest.estimatedHours;
    const scale = input.hours == null ? 1 : est > 0 ? input.hours / est : 0;
    const booked = input.hours == null ? est : input.hours;
    for (const l of lines) {
      const j = jobOf.get(l.jobId)!, o = opOf.get(l.jobOperationId)!;
      const h = input.hours != null && est <= 0 ? input.hours / lines.length : l.hours * scale;
      await tx
        .update(jobOperations)
        .set({
          quantityGood: sql`${jobOperations.quantityGood} + ${l.quantity}`,
          actualHours: sql`round((${jobOperations.actualHours} + ${r4(h)})::numeric, 4)`,
          actualCost: sql`round((${jobOperations.actualCost} + ${r4(h * o.rate)})::numeric, 4)`,
        })
        .where(eq(jobOperations.id, o.id));
      await logEvent(tx, ctx, "job", j.id, "nest_cut", { nest: nest.number, quantity: l.quantity, operation: o.sequence, hours: r4(h) });
      // Costs first: a job that finishes here puts its parts into stock at what they cost.
      await refreshJobActual(tx, j.id);
      if (o.quantityGood + l.quantity >= j.quantity - 1e-9) await finishStep(tx, ctx, o.id, { quantityGood: 0, quantityScrap: 0 });
      else await syncMade(tx, ctx, j.id);
    }
    await tx.update(nests).set({ status: "cut", cutAt: new Date(), actualHours: r4(booked), layout: layout as unknown as Record<string, unknown>[] }).where(eq(nests.id, id));
    await logEvent(tx, ctx, "nest", id, "cut", { sheets: layout.length, hours: r4(booked), remnants: remnantLots.join(", ") || undefined });
    return { remnants: remnantLots };
  });
}

/** Cancel a planned nest: its parts can be nested again and the jobs' material estimate comes back. */
export async function cancelNest(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, EDITORS);
  return db.transaction(async (tx) => {
    const [nest] = await tx.select().from(nests).where(and(eq(nests.orgId, ctx.orgId), eq(nests.id, id))).for("update");
    if (!nest) throw notFound("Nest");
    if (nest.status !== "planned") throw conflict(nest.status === "cut" ? "This nest has been cut: its material and parts are booked, so it can no longer be cancelled" : "This nest was cancelled");
    for (const l of await tx.select().from(nestLines).where(eq(nestLines.nestId, id))) {
      await tx.update(jobMaterials).set({ quantityRequired: sql`greatest(0, round((${jobMaterials.quantityRequired} - ${l.requiredDelta})::numeric, 4))` }).where(eq(jobMaterials.id, l.jobMaterialId));
      await logEvent(tx, ctx, "job", l.jobId, "unnested", { nest: nest.number });
    }
    await tx.update(nests).set({ status: "cancelled" }).where(eq(nests.id, id));
    await logEvent(tx, ctx, "nest", id, "cancelled", {});
    return { ok: true };
  });
}

/** The planned nest holding this job operation or job material, if any (for guards elsewhere). */
export async function plannedNestFor(tx: Db | Tx, by: { jobOperationId?: string; jobMaterialId?: string; jobIds?: string[] }) {
  const [row] = await tx
    .select({ number: nests.number })
    .from(nestLines)
    .innerJoin(nests, eq(nests.id, nestLines.nestId))
    .where(
      and(
        eq(nests.status, "planned"),
        by.jobOperationId ? eq(nestLines.jobOperationId, by.jobOperationId) : undefined,
        by.jobMaterialId ? eq(nestLines.jobMaterialId, by.jobMaterialId) : undefined,
        by.jobIds ? inArray(nestLines.jobId, by.jobIds.length ? by.jobIds : ["00000000-0000-0000-0000-000000000000"]) : undefined,
      ),
    )
    .limit(1);
  return row?.number ?? null;
}

