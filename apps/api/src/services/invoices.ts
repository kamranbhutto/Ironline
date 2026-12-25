/**
 * Invoices, credit notes and payments.
 *
 *  - An invoice is made from what shipped on one order and is not invoiced yet. Drafts keep their
 *    quantities, so the same parts are never on two invoices.
 *  - Issuing gives the next number (no gaps) and freezes the customer, shop and bank details. An
 *    issued invoice is never changed or deleted: a credit note cancels it, whole. The parts can
 *    then be invoiced again if asked.
 *  - Payments are typed in by hand; no money moves. Paid, part paid and overdue are worked out
 *    from the balance and due date, never stored.
 */
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { invoiceTotals, lineAmount, PAYMENT_METHODS, round } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import { customers, events, invoiceLines, invoices, organizations, payments, salesOrderLines, salesOrders, users, type Address, type InvoiceParty } from "../db/schema.ts";
import { addDays, badRequest, conflict, FINANCE, HttpError, notFound, requireRole, today, type Ctx } from "../ctx.ts";
import { like, logEvent, nextNumber } from "./common.ts";

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Operators work from the shop floor; what customers owe is not shown to them. */
export const seesInvoices = (ctx: Ctx) => ctx.role !== "operator";
function mustSee(ctx: Ctx) {
  if (!seesInvoices(ctx)) throw new HttpError(403, "forbidden", "Your role does not allow this action");
}

// ── What is left to invoice ─────────────────────────────────────────────────

/** Quantity of an order line on invoices, leaving out ones credited to be invoiced again. */
const invoicedOf = (lineId: SQL, exceptInvoice?: string) => sql`coalesce((
  select sum(il.quantity) from invoice_lines il join invoices v on v.id = il.invoice_id
  where il.sales_order_line_id = ${lineId} and v.kind = 'invoice'
    ${exceptInvoice ? sql`and v.id <> ${exceptInvoice}` : sql``}
    and not exists (select 1 from invoices c where c.credit_of_id = v.id and c.rebill)), 0)`;

type Billable = { id: string; line_no: number; description: string; part_number: string | null; unit_price: number; invoiced: number; left: number };

export async function billableLines(db: Db | Tx, orderId: string, exceptInvoice?: string) {
  const res = await db.execute<Billable>(sql`
    select l.id, l.line_no, l.description, i.part_number, l.unit_price::float, ${invoicedOf(sql`l.id`, exceptInvoice)}::float as invoiced,
      greatest(0, l.quantity_shipped - ${invoicedOf(sql`l.id`, exceptInvoice)})::float as left
    from sales_order_lines l left join items i on i.id = l.item_id
    where l.sales_order_id = ${orderId} order by l.line_no`);
  return res.rows;
}

/** Orders with shipped parts that are on no invoice. */
export async function toInvoice(db: Db, ctx: Ctx) {
  mustSee(ctx);
  const res = await db.execute<{ id: string; number: string; customerId: string; customerName: string; customerPo: string | null; parts: number; value: number }>(sql`
    with left_over as (
      select l.sales_order_id, l.unit_price, l.quantity_shipped - ${invoicedOf(sql`l.id`)} as qty
      from sales_order_lines l where l.org_id = ${ctx.orgId} and l.quantity_shipped > 0)
    select o.id, o.number, o.customer_id as "customerId", c.name as "customerName", o.customer_po as "customerPo",
      sum(x.qty)::float as parts, sum(round(x.qty * x.unit_price, 2))::float as value
    from left_over x join sales_orders o on o.id = x.sales_order_id join customers c on c.id = o.customer_id
    where x.qty > 0 and o.status <> 'cancelled' group by o.id, c.name order by o.created_at`);
  return res.rows;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Every invoice of the shop with what was paid, the balance and where it stands today. */
const withBalance = (ctx: Ctx) => sql`(
  select b.*, case
      when b.status = 'draft' then 'draft'
      when b.kind = 'credit' then 'credit_note'
      when b.balance < 0 then 'refund_due'
      when b.credit_id is not null then 'credited'
      when b.balance = 0 then 'paid'
      when b.due_date < ${today()}::date then 'overdue'
      when b.paid > 0 then 'part_paid'
      else 'unpaid' end as state
  from (
    select v.*, p.paid, c.id as credit_id, c.number as credit_number,
      case when v.status = 'draft' or v.kind = 'credit' then 0 else v.total - p.paid - coalesce(c.total, 0) end as balance
    from invoices v
    left join invoices c on c.credit_of_id = v.id
    cross join lateral (select coalesce(sum(amount), 0) as paid from payments where invoice_id = v.id) p
    where v.org_id = ${ctx.orgId}) b)`;

export const invoiceQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["draft", "open", "overdue", "paid", "credits"]).optional(),
  customerId: z.uuid().optional(),
});

export async function listInvoices(db: Db, ctx: Ctx, opts: z.infer<typeof invoiceQuery> = {}) {
  mustSee(ctx);
  const states = { draft: ["draft"], open: ["unpaid", "part_paid", "overdue", "refund_due"], overdue: ["overdue"], paid: ["paid"], credits: ["credit_note", "credited"] };
  const where = [sql`true`];
  if (opts.status) where.push(sql`b.state in (${sql.join(states[opts.status].map((s) => sql`${s}`), sql`, `)})`);
  if (opts.customerId) where.push(sql`b.customer_id = ${opts.customerId}`);
  if (opts.q) where.push(sql`(b.number ilike ${like(opts.q)} or c.name ilike ${like(opts.q)} or o.number ilike ${like(opts.q)} or o.customer_po ilike ${like(opts.q)})`);
  const res = await db.execute(sql`
    select b.id, b.kind, b.number, b.state, b.issue_date::text as "issueDate", b.due_date::text as "dueDate", b.currency,
      b.total::float, b.paid::float, b.balance::float, b.customer_id as "customerId", coalesce(b.bill_to->>'name', c.name) as "customerName",
      b.sales_order_id as "salesOrderId", o.number as "orderNumber"
    from ${withBalance(ctx)} b join customers c on c.id = b.customer_id join sales_orders o on o.id = b.sales_order_id
    where ${sql.join(where, sql` and `)}
    order by (b.status = 'draft') desc, b.created_at desc limit 500`);
  return res.rows;
}

/** The figures over the list (money to pay back is kept apart), and per customer how long their unpaid invoices are overdue. */
export async function invoiceSummary(db: Db, ctx: Ctx) {
  mustSee(ctx);
  const waiting = await toInvoice(db, ctx);
  const owing = (await db.execute<{ customerId: string; customerName: string; notDue: number; d30: number; d60: number; older: number; payBack: number; balance: number }>(sql`
    select b.customer_id as "customerId", c.name as "customerName",
      coalesce(sum(b.balance) filter (where b.balance > 0 and b.due_date >= ${today()}::date), 0)::float as "notDue",
      coalesce(sum(b.balance) filter (where b.balance > 0 and ${today()}::date - b.due_date between 1 and 30), 0)::float as d30,
      coalesce(sum(b.balance) filter (where b.balance > 0 and ${today()}::date - b.due_date between 31 and 60), 0)::float as d60,
      coalesce(sum(b.balance) filter (where b.balance > 0 and ${today()}::date - b.due_date > 60), 0)::float as older,
      coalesce(-sum(b.balance) filter (where b.balance < 0), 0)::float as "payBack",
      sum(b.balance)::float as balance
    from ${withBalance(ctx)} b join customers c on c.id = b.customer_id
    where b.balance <> 0 group by b.customer_id, c.name order by sum(b.balance) desc`)).rows;
  const [money] = (await db.execute<{ received: number; drafts: number }>(sql`
    select (select coalesce(sum(amount), 0)::float from payments where org_id = ${ctx.orgId} and paid_on > ${addDays(today(), -30)}::date) as received,
      (select count(*)::int from invoices where org_id = ${ctx.orgId} and status = 'draft') as drafts`)).rows;
  const add = (...keys: ("notDue" | "d30" | "d60" | "older")[]) => round(owing.reduce((a, o) => a + keys.reduce((b, k) => b + o[k], 0), 0), 2);
  return {
    toInvoice: { orders: waiting.length, value: round(waiting.reduce((a, o) => a + o.value, 0), 2) },
    unpaid: add("notDue", "d30", "d60", "older"),
    overdue: add("d30", "d60", "older"),
    received30: money!.received,
    drafts: money!.drafts,
    owing,
  };
}

const addressText = (a: Address | null | undefined) =>
  [a?.line1, a?.line2, [a?.postalCode, a?.city].filter(Boolean).join(" "), a?.region, a?.country].filter(Boolean).join("\n");

/** Shop and customer as they stand now: shown on a draft, copied onto the invoice when issued. */
async function parties(db: Db | Tx, ctx: Ctx, customerId: string): Promise<{ seller: InvoiceParty; billTo: InvoiceParty; currency: string }> {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
  const [c] = await db.select().from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, customerId)));
  const d = (org!.settings.details ?? {}) as Record<string, string | undefined>;
  return {
    currency: org!.currency,
    seller: { name: org!.name, address: d.address ?? "", taxId: d.taxId ?? "", phone: d.phone ?? "", email: d.email ?? "", paymentInfo: d.paymentInfo ?? "", footer: d.invoiceFooter ?? "" },
    billTo: { name: c!.name, address: addressText(c!.billingAddress), taxId: c!.taxId ?? "" },
  };
}

export async function getInvoice(db: Db, ctx: Ctx, id: string) {
  mustSee(ctx);
  const [v] = (await db.execute<{ state: string; paid: number; balance: number; credit_id: string | null; credit_number: string | null }>(sql`
    select b.state, b.paid::float, b.balance::float, b.credit_id, b.credit_number from ${withBalance(ctx)} b where b.id = ${id}`)).rows;
  if (!v) throw notFound("Invoice");
  const [row] = await db.select({ invoice: invoices, order: { number: salesOrders.number, customerPo: salesOrders.customerPo } }).from(invoices).innerJoin(salesOrders, eq(salesOrders.id, invoices.salesOrderId)).where(eq(invoices.id, id));
  const inv = row!.invoice;
  const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).orderBy(asc(invoiceLines.sequence));
  const draft = inv.status === "draft";
  const now = draft ? await parties(db, ctx, inv.customerId) : null;
  const left = draft ? new Map((await billableLines(db, inv.salesOrderId, id)).map((l) => [l.id, l.left])) : null;
  const paid = await db
    .select({ id: payments.id, paidOn: payments.paidOn, amount: payments.amount, method: payments.method, reference: payments.reference, by: users.name })
    .from(payments).leftJoin(users, eq(users.id, payments.createdBy)).where(eq(payments.invoiceId, id)).orderBy(asc(payments.paidOn), asc(payments.createdAt));
  const log = await db
    .select({ id: events.id, action: events.action, data: events.data, createdAt: events.createdAt, userName: users.name })
    .from(events).leftJoin(users, eq(users.id, events.userId))
    .where(and(eq(events.orgId, ctx.orgId), eq(events.entity, "invoice"), eq(events.entityId, id))).orderBy(desc(events.createdAt));
  const [of] = inv.creditOfId ? await db.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, inv.creditOfId)) : [];
  return {
    ...inv,
    currency: now?.currency ?? inv.currency,
    seller: inv.seller ?? now!.seller,
    billTo: inv.billTo ?? now!.billTo,
    orderNumber: row!.order.number,
    customerPo: row!.order.customerPo,
    state: v.state, paid: v.paid, balance: v.balance,
    creditId: v.credit_id, creditNumber: v.credit_number, creditOfNumber: of?.number ?? null,
    lines: lines.map((l) => ({ ...l, max: l.salesOrderLineId && left ? left.get(l.salesOrderLineId) ?? 0 : null })),
    payments: paid,
    log,
  };
}

/** Invoices of one order, for the order page. */
export async function orderInvoices(db: Db, ctx: Ctx, orderId: string) {
  if (!seesInvoices(ctx)) return [];
  const res = await db.execute<{ id: string; number: string | null; state: string; total: number; balance: number; currency: string; issueDate: string | null }>(sql`
    select b.id, b.number, b.state, b.total::float, b.balance::float, b.currency, b.issue_date::text as "issueDate"
    from ${withBalance(ctx)} b where b.sales_order_id = ${orderId} order by b.created_at`);
  return res.rows;
}

// ── Drafts ──────────────────────────────────────────────────────────────────

/** Lock the order and its lines, in the same order as shipping does, so quantities stand still. */
async function lockOrder(tx: Tx, ctx: Ctx, orderId: string) {
  const [o] = await tx.select().from(salesOrders).where(and(eq(salesOrders.orgId, ctx.orgId), eq(salesOrders.id, orderId))).for("update");
  if (!o) throw notFound("Sales order");
  await tx.select({ id: salesOrderLines.id }).from(salesOrderLines).where(eq(salesOrderLines.salesOrderId, orderId)).for("update");
  return o;
}

async function lockInvoice(tx: Tx, ctx: Ctx, id: string) {
  const [v] = await tx.select().from(invoices).where(and(eq(invoices.orgId, ctx.orgId), eq(invoices.id, id))).for("update");
  if (!v) throw notFound("Invoice");
  return v;
}
const mustBeDraft = (v: { status: string }) => {
  if (v.status !== "draft") throw conflict("This invoice is issued and can no longer be changed. Make a credit note to cancel it.");
};

/** A draft invoice for everything shipped on the order and not invoiced yet. */
export async function createInvoice(db: Db, ctx: Ctx, orderId: string) {
  requireRole(ctx, FINANCE);
  const id = await db.transaction(async (tx) => {
    const o = await lockOrder(tx, ctx, orderId);
    if (o.status === "cancelled") throw conflict("This order was cancelled");
    const left = (await billableLines(tx, orderId)).filter((l) => l.left > 0);
    if (!left.length) throw conflict("Nothing to invoice: ship parts first, or see this order's other invoices");
    const [c] = await tx.select({ terms: customers.paymentTermsDays, taxRate: customers.taxRate }).from(customers).where(eq(customers.id, o.customerId));
    const [org] = await tx.select({ currency: organizations.currency, settings: organizations.settings }).from(organizations).where(eq(organizations.id, ctx.orgId));
    const taxRate = c!.taxRate ?? ((org!.settings.details as { taxRate?: number } | undefined)?.taxRate ?? 0);
    const lines = left.map((l) => ({
      salesOrderLineId: l.id, quantity: r4(l.left), unitPrice: l.unit_price,
      description: l.part_number && !l.description.includes(l.part_number) ? `${l.part_number} ${l.description}` : l.description,
    }));
    const [v] = await tx.insert(invoices).values({ orgId: ctx.orgId, customerId: o.customerId, salesOrderId: orderId, termsDays: c!.terms, taxRate, currency: org!.currency, ...checkTotals(lines, taxRate), createdBy: ctx.userId }).returning();
    await writeLines(tx, ctx, v!.id, lines);
    await logEvent(tx, ctx, "invoice", v!.id, "created", { order: o.number });
    return v!.id;
  });
  return getInvoice(db, ctx, id);
}

export const invoiceSchema = z.object({
  taxRate: z.number().min(0).max(100),
  termsDays: z.number().int().min(0).max(365),
  notes: z.string().trim().max(2000).nullish(),
  lines: z.array(z.object({
    salesOrderLineId: z.uuid().nullish(),
    description: z.string().trim().min(1).max(1000),
    quantity: z.number().min(0.0001).max(1e9),
    unitPrice: z.number().min(-1e10).max(1e10),
  })).min(1).max(500),
});
type LineInput = z.infer<typeof invoiceSchema>["lines"];

function checkTotals(lines: { quantity: number; unitPrice: number }[], taxRate: number) {
  const t = invoiceTotals(lines, taxRate);
  if (Math.abs(t.total) >= 1e10 || lines.some((l) => Math.abs(lineAmount(l)) >= 1e10)) throw badRequest("This amount is too large");
  return t;
}
async function writeLines(tx: Tx, ctx: Ctx, invoiceId: string, lines: LineInput) {
  await tx.insert(invoiceLines).values(lines.map((l, i) => ({ orgId: ctx.orgId, invoiceId, sequence: i + 1, salesOrderLineId: l.salesOrderLineId ?? null, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, amount: lineAmount(l) })));
}

export async function updateInvoice(db: Db, ctx: Ctx, id: string, input: z.infer<typeof invoiceSchema>) {
  requireRole(ctx, FINANCE);
  await db.transaction(async (tx) => {
    const [at] = await tx.select({ orderId: invoices.salesOrderId }).from(invoices).where(and(eq(invoices.orgId, ctx.orgId), eq(invoices.id, id)));
    if (!at) throw notFound("Invoice");
    await lockOrder(tx, ctx, at.orderId);
    mustBeDraft(await lockInvoice(tx, ctx, id));
    const lines = input.lines.map((l) => ({ ...l, quantity: r4(l.quantity), unitPrice: r4(l.unitPrice) }));
    const can = new Map((await billableLines(tx, at.orderId, id)).map((l) => [l.id, l]));
    const want = new Map<string, number>();
    for (const l of lines) {
      if (!l.salesOrderLineId) continue;
      const line = can.get(l.salesOrderLineId);
      if (!line) throw badRequest("A line is not on this order");
      if (l.unitPrice < 0) throw badRequest("Line {line}: the price cannot be negative", { line: line.line_no });
      want.set(line.id, r4((want.get(line.id) ?? 0) + l.quantity));
      if (want.get(line.id)! > line.left + 1e-9) throw conflict("Line {line}: only {quantity} shipped and not invoiced yet", { line: line.line_no, quantity: r4(line.left) });
    }
    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
    await writeLines(tx, ctx, id, lines);
    await tx.update(invoices).set({ taxRate: input.taxRate, termsDays: input.termsDays, notes: input.notes || null, ...checkTotals(lines, input.taxRate), updatedAt: new Date() }).where(eq(invoices.id, id));
  });
  return getInvoice(db, ctx, id);
}

export async function deleteInvoice(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, FINANCE);
  await db.transaction(async (tx) => {
    const v = await lockInvoice(tx, ctx, id);
    mustBeDraft(v);
    await tx.delete(invoices).where(eq(invoices.id, id));
    await logEvent(tx, ctx, "sales_order", v.salesOrderId, "invoice_draft_deleted", { total: v.total });
  });
}

// ── Issue, credit, payments ─────────────────────────────────────────────────

/** Give the invoice its number and date, and freeze what is printed on it. */
export async function issueInvoice(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, FINANCE);
  await db.transaction(async (tx) => {
    const v = await lockInvoice(tx, ctx, id);
    mustBeDraft(v);
    if (v.total <= 0) throw badRequest("An invoice needs a total above zero");
    const number = await nextNumber(tx, ctx.orgId, "invoice");
    const day = today();
    await tx.update(invoices).set({ status: "issued", number, issueDate: day, dueDate: addDays(day, v.termsDays), ...(await parties(tx, ctx, v.customerId)), updatedAt: new Date() }).where(eq(invoices.id, id));
    await logEvent(tx, ctx, "invoice", id, "issued", { number, total: v.total });
    await logEvent(tx, ctx, "sales_order", v.salesOrderId, "invoiced", { number, total: v.total });
  });
  return getInvoice(db, ctx, id);
}

export const creditSchema = z.object({ reason: z.string().trim().min(1).max(500), rebill: z.boolean() });

/** Cancel an issued invoice with a credit note for the whole amount. */
export async function creditInvoice(db: Db, ctx: Ctx, id: string, input: z.infer<typeof creditSchema>) {
  requireRole(ctx, FINANCE);
  const creditId = await db.transaction(async (tx) => {
    const v = await lockInvoice(tx, ctx, id);
    if (v.kind !== "invoice" || v.status !== "issued") throw conflict("Only an issued invoice can be cancelled with a credit note");
    const [had] = await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.creditOfId, id));
    if (had) throw conflict("This invoice is already cancelled by {number}", { number: had.number! });
    const number = await nextNumber(tx, ctx.orgId, "credit_note");
    const day = today();
    const [c] = await tx.insert(invoices).values({
      orgId: ctx.orgId, kind: "credit", status: "issued", number, customerId: v.customerId, salesOrderId: v.salesOrderId, creditOfId: id, rebill: input.rebill,
      issueDate: day, dueDate: day, termsDays: 0, taxRate: v.taxRate, currency: v.currency, seller: v.seller, billTo: v.billTo, notes: input.reason,
      subtotal: v.subtotal, tax: v.tax, total: v.total, createdBy: ctx.userId,
    }).returning({ id: invoices.id });
    const lines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).orderBy(asc(invoiceLines.sequence));
    await tx.insert(invoiceLines).values(lines.map(({ id: _i, invoiceId: _v, ...l }) => ({ ...l, invoiceId: c!.id })));
    await logEvent(tx, ctx, "invoice", c!.id, "issued", { number, total: v.total });
    await logEvent(tx, ctx, "invoice", id, "credited", { number, reason: input.reason, rebill: input.rebill });
    await logEvent(tx, ctx, "sales_order", v.salesOrderId, "credited", { number, invoice: v.number });
    return c!.id;
  });
  return getInvoice(db, ctx, creditId);
}

export const paymentSchema = z.object({
  paidOn: z.iso.date(),
  amount: z.number().min(-1e10).max(1e10).refine((n) => round(n, 2) !== 0, "Enter an amount"),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: z.string().trim().max(200).nullish(),
});

async function balanceOf(tx: Tx, ctx: Ctx, id: string) {
  const [b] = (await tx.execute<{ balance: number }>(sql`select b.balance::float from ${withBalance(ctx)} b where b.id = ${id}`)).rows;
  return round(b!.balance, 2);
}

/** Record money received, up to the balance; or money paid back when the customer paid too much. */
export async function addPayment(db: Db, ctx: Ctx, id: string, input: z.infer<typeof paymentSchema>) {
  requireRole(ctx, FINANCE);
  await db.transaction(async (tx) => {
    const v = await lockInvoice(tx, ctx, id);
    if (v.kind !== "invoice" || v.status !== "issued") throw conflict("Issue the invoice before recording a payment");
    // One day of room: "today" may already have started where the shop is.
    if (input.paidOn > addDays(today(), 1)) throw badRequest("The payment date is in the future", undefined, { paidOn: "The payment date is in the future" });
    const amount = round(input.amount, 2);
    const balance = await balanceOf(tx, ctx, id);
    if (amount > 0 && amount > Math.max(0, balance)) throw conflict("Only {amount} is left to pay on this invoice", { amount: Math.max(0, balance).toFixed(2) });
    if (amount < 0 && amount < Math.min(0, balance)) throw conflict("Only {amount} can be paid back on this invoice", { amount: Math.abs(Math.min(0, balance)).toFixed(2) });
    await tx.insert(payments).values({ orgId: ctx.orgId, invoiceId: id, paidOn: input.paidOn, amount, method: input.method, reference: input.reference || null, createdBy: ctx.userId });
    await logEvent(tx, ctx, "invoice", id, "payment", { amount, paidOn: input.paidOn, method: input.method });
  });
  return getInvoice(db, ctx, id);
}

/** Take back a payment typed in by mistake; the history keeps it. */
export async function removePayment(db: Db, ctx: Ctx, id: string, paymentId: string) {
  requireRole(ctx, FINANCE);
  await db.transaction(async (tx) => {
    await lockInvoice(tx, ctx, id);
    const [p] = await tx.delete(payments).where(and(eq(payments.orgId, ctx.orgId), eq(payments.invoiceId, id), eq(payments.id, paymentId))).returning();
    if (!p) throw notFound("Payment");
    await logEvent(tx, ctx, "invoice", id, "payment_removed", { amount: p.amount, paidOn: p.paidOn });
  });
  return getInvoice(db, ctx, id);
}
