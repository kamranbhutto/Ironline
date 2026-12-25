import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { COOKIE } from "../app.ts";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

type Call = Awaited<ReturnType<typeof shop>>["call"];
const today = () => new Date().toISOString().slice(0, 10);

/** An order for 10 parts at 12.50 whose job is finished, ready to ship. */
async function madeOrder(call: Call, customer: object = {}) {
  const wc = (await call("POST", "/work-centers", { code: `W${Math.random()}`.slice(0, 12), name: "Saw", hourlyRate: 60 })).body;
  const part = (await call("POST", "/items", { partNumber: `P${Math.random()}`.slice(0, 12), description: "Plate", routing: [{ workCenterId: wc.id, runHoursPerUnit: 0.01 }] })).body;
  const cust = (await call("POST", "/customers", { name: "Buyer SA", paymentTermsDays: 45, taxId: "FR123", billingAddress: { line1: "1 rue A", postalCode: "75001", city: "Paris" }, ...customer })).body;
  const q = (await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: part.id, description: "Plate", quantity: 10, unitPriceOverride: 12.5 }] })).body;
  const o = (await call("POST", `/quotes/${q.id}/convert`, { customerPo: "PO-9" })).body;
  const so = (await call("GET", `/sales-orders/${o.id}`)).body;
  const job = so.lines[0].jobs[0].id;
  await env.db.execute(sql`update jobs set status = 'complete', quantity_completed = 10 where id = ${job}`);
  const ship = (quantity: number) => call("POST", `/sales-orders/${o.id}/ship`, { lines: [{ lineId: so.lines[0].id, quantity }] });
  return { id: o.id as string, number: so.number as string, lineId: so.lines[0].id as string, customer: cust, ship };
}
const put = (inv: { taxRate: number; termsDays: number; lines: object[] }, over: object = {}) => ({ taxRate: inv.taxRate, termsDays: inv.termsDays, lines: inv.lines, ...over });

describe("invoices", () => {
  it("bills each delivery once, freezes at issue, and tracks payments", async () => {
    const { call } = await shop(env.app);
    await call("PUT", "/org", { name: "Ma Tôlerie", currency: "EUR", address: "2 rue B", taxId: "FR999", taxRate: 20, paymentInfo: "IBAN X" });
    const o = await madeOrder(call);
    expect((await call("POST", `/sales-orders/${o.id}/invoices`)).status).toBe(409); // nothing shipped

    await o.ship(4);
    expect((await call("GET", "/invoices/to-invoice")).body).toEqual([expect.objectContaining({ number: o.number, parts: 4, value: 50 })]);
    const a = (await call("POST", `/sales-orders/${o.id}/invoices`)).body;
    expect(a).toMatchObject({ state: "draft", number: null, taxRate: 20, termsDays: 45, subtotal: 50, tax: 10, total: 60, currency: "EUR", billTo: { name: "Buyer SA", address: "1 rue A\n75001 Paris", taxId: "FR123" } });
    // The draft keeps its parts: no second invoice for them, and no more than was shipped.
    expect((await call("POST", `/sales-orders/${o.id}/invoices`)).status).toBe(409);
    expect((await call("PUT", `/invoices/${a.id}`, put(a, { lines: [{ ...a.lines[0], quantity: 5 }] }))).body.error.message).toBe("Line 1: only 4 shipped and not invoiced yet");
    expect((await call("PUT", `/invoices/${a.id}`, put(a, { lines: [{ ...a.lines[0], quantity: 2 }, { ...a.lines[0], quantity: 3 }] }))).status).toBe(409);
    const b = (await call("PUT", `/invoices/${a.id}`, put(a, { lines: [a.lines[0], { description: "Transport", quantity: 1, unitPrice: 15 }] }))).body;
    expect(b).toMatchObject({ subtotal: 65, tax: 13, total: 78 });
    expect((await call("POST", `/invoices/${a.id}/payments`, { paidOn: today(), amount: 5 })).status).toBe(409); // not issued

    const i = (await call("POST", `/invoices/${a.id}/issue`)).body;
    expect(i).toMatchObject({ number: "INV-00001", state: "unpaid", issueDate: today(), balance: 78, seller: { name: "Ma Tôlerie", paymentInfo: "IBAN X" } });
    expect((new Date(i.dueDate).getTime() - new Date(i.issueDate).getTime()) / 86400000).toBe(45);
    // Frozen: no edit, no delete, no second issue; later changes to shop and customer don't touch it.
    for (const r of [await call("PUT", `/invoices/${a.id}`, put(i)), await call("DELETE", `/invoices/${a.id}`), await call("POST", `/invoices/${a.id}/issue`)]) expect(r.status).toBe(409);
    await call("PUT", "/org", { name: "New name", currency: "USD" });
    await call("PATCH", `/customers/${o.customer.id}`, { name: "Renamed" });
    expect((await call("GET", `/invoices/${a.id}`)).body).toMatchObject({ currency: "EUR", seller: { name: "Ma Tôlerie" }, billTo: { name: "Buyer SA" } });

    // The rest ships later: the next invoice holds only the rest.
    await o.ship(6);
    const c = (await call("POST", `/sales-orders/${o.id}/invoices`)).body;
    expect(c.lines).toEqual([expect.objectContaining({ quantity: 6, unitPrice: 12.5 })]);
    expect((await call("GET", "/invoices/to-invoice")).body).toEqual([]);
    const so = (await call("GET", `/sales-orders/${o.id}`)).body;
    expect(so.lines[0]).toMatchObject({ invoiced: 10, toInvoice: 0 });
    expect(so.invoices).toHaveLength(2);

    // Payments: part, too much, the rest; a wrong one can be taken back.
    expect((await call("POST", `/invoices/${a.id}/payments`, { paidOn: today(), amount: 28 })).body).toMatchObject({ state: "part_paid", paid: 28, balance: 50 });
    expect((await call("POST", `/invoices/${a.id}/payments`, { paidOn: today(), amount: 50.01 })).body.error.message).toBe("Only 50.00 is left to pay on this invoice");
    expect((await call("POST", `/invoices/${a.id}/payments`, { paidOn: today(), amount: -1 })).status).toBe(409);
    expect((await call("POST", `/invoices/${a.id}/payments`, { paidOn: "2199-01-01", amount: 1 })).status).toBe(400);
    const p = (await call("POST", `/invoices/${a.id}/payments`, { paidOn: today(), amount: 50 })).body;
    expect(p).toMatchObject({ state: "paid", balance: 0 });
    expect((await call("DELETE", `/invoices/${a.id}/payments/${p.payments[1].id}`)).body).toMatchObject({ state: "part_paid", balance: 50 });

    // Overdue comes from the due date alone.
    await env.db.execute(sql`update invoices set due_date = current_date - 40 where id = ${a.id}`);
    expect((await call("GET", "/invoices?status=overdue")).body).toEqual([expect.objectContaining({ number: "INV-00001", state: "overdue" })]);
    const s = (await call("GET", "/invoices/summary")).body;
    expect(s).toMatchObject({ unpaid: 50, overdue: 50, received30: 28, drafts: 1, toInvoice: { orders: 0 } });
    expect(s.owing).toEqual([expect.objectContaining({ d30: 0, d60: 50, balance: 50 })]);
    expect((await call("GET", "/search?q=INV-0")).body).toEqual([expect.objectContaining({ kind: "invoice", id: a.id })]);
  });

  it("cancels an issued invoice whole with a credit note, and leaves no gap in the numbers", async () => {
    const { call } = await shop(env.app);
    const o = await madeOrder(call, { taxRate: 10 });
    await o.ship(10);
    const a = (await call("POST", `/sales-orders/${o.id}/invoices`)).body;
    expect(a).toMatchObject({ taxRate: 10, total: 137.5 });
    // Refused at issue: no number is used up. A deleted draft uses none either.
    await call("PUT", `/invoices/${a.id}`, put(a, { lines: [{ ...a.lines[0], unitPrice: 0 }] }));
    expect((await call("POST", `/invoices/${a.id}/issue`)).status).toBe(400);
    expect((await call("DELETE", `/invoices/${a.id}`)).status).toBe(204);
    const b = (await call("POST", `/sales-orders/${o.id}/invoices`)).body;
    expect((await call("POST", `/invoices/${b.id}/credit`, { reason: "x", rebill: true })).status).toBe(409); // a draft
    expect((await call("POST", `/invoices/${b.id}/issue`)).body.number).toBe("INV-00001");
    await call("POST", `/invoices/${b.id}/payments`, { paidOn: today(), amount: 37.5 });

    const cn = await call("POST", `/invoices/${b.id}/credit`, { reason: "Wrong price", rebill: true });
    expect(cn.body).toMatchObject({ kind: "credit", number: "CN-00001", creditOfNumber: "INV-00001", total: 137.5, state: "credit_note", balance: 0 });
    expect((await call("POST", `/invoices/${b.id}/credit`, { reason: "again", rebill: true })).status).toBe(409);
    expect((await call("POST", `/invoices/${cn.body.id}/credit`, { reason: "again", rebill: true })).status).toBe(409);
    expect((await call("GET", `/invoices/${b.id}`)).body).toMatchObject({ state: "refund_due", balance: -37.5, creditNumber: "CN-00001" });
    expect((await call("GET", "/invoices/summary")).body).toMatchObject({ unpaid: 0, overdue: 0, owing: [{ payBack: 37.5, balance: -37.5 }] });
    expect((await call("POST", `/invoices/${b.id}/payments`, { paidOn: today(), amount: -40 })).status).toBe(409);
    expect((await call("POST", `/invoices/${b.id}/payments`, { paidOn: today(), amount: -37.5 })).body).toMatchObject({ state: "credited", balance: 0 });

    // Its parts can be invoiced again; credited without that, they cannot.
    const again = (await call("POST", `/sales-orders/${o.id}/invoices`)).body;
    expect(again.lines[0].quantity).toBe(10);
    expect((await call("POST", `/invoices/${again.id}/issue`)).body.number).toBe("INV-00002");
    await call("POST", `/invoices/${again.id}/credit`, { reason: "Parts sent back", rebill: false });
    expect((await call("POST", `/sales-orders/${o.id}/invoices`)).status).toBe(409);

    // The accountant's list adds up to zero: two invoices, two credit notes.
    const rows = (await call("GET", "/reports/datasets/invoices")).body.rows as { total: number }[];
    expect(rows).toHaveLength(4);
    expect(rows.reduce((x, r) => x + r.total, 0)).toBe(0);
  });

  it("makes one invoice when two people click at once, and numbers a rush without gaps", async () => {
    const { call } = await shop(env.app);
    const o = await madeOrder(call);
    await o.ship(5);
    const made = await Promise.all([1, 2, 3].map(() => call("POST", `/sales-orders/${o.id}/invoices`)));
    expect(made.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const orders = await Promise.all([1, 2, 3, 4].map(async () => { const x = await madeOrder(call); await x.ship(1); return (await call("POST", `/sales-orders/${x.id}/invoices`)).body.id; }));
    const nums = await Promise.all(orders.map(async (id) => (await call("POST", `/invoices/${id}/issue`)).body.number));
    expect(nums.sort()).toEqual(["INV-00001", "INV-00002", "INV-00003", "INV-00004"]);
    // Two payments at once cannot pay more than the balance.
    const pay = await Promise.all([1, 2].map(() => call("POST", `/invoices/${orders[0]}/payments`, { paidOn: today(), amount: 12.5 })));
    expect(pay.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("is for owners, admins and accounting; hidden from operators and other shops", async () => {
    const owner = await shop(env.app);
    const o = await madeOrder(owner.call);
    await o.ship(10);
    const inv = (await owner.call("POST", `/sales-orders/${o.id}/invoices`)).body;
    const as = async (role: string) => {
      const link = (await owner.call("POST", "/team/invites", { name: role, email: `${role}-${Date.now()}@example.test`, role })).body;
      const r = await env.app.inject({ method: "POST", url: "/api/v1/auth/join", payload: { token: link.token, password: "a long enough password" } });
      const cookie = r.cookies.find((c) => c.name === COOKIE)!.value;
      return async (method: "GET" | "POST", url: string, payload?: unknown) => { const x = await env.app.inject({ method, url: `/api/v1${url}`, payload: payload as object, cookies: { [COOKIE]: cookie } }); return { status: x.statusCode, body: x.json() }; };
    };
    const op = await as("operator");
    for (const u of ["/invoices", "/invoices/summary", "/invoices/to-invoice", `/invoices/${inv.id}`, "/reports/datasets/invoices"]) expect((await op("GET", u)).status).toBe(403);
    expect((await op("GET", `/sales-orders/${o.id}`)).body.invoices).toEqual([]);
    const planner = await as("planner");
    expect((await planner("GET", `/invoices/${inv.id}`)).status).toBe(200);
    expect((await planner("POST", `/invoices/${inv.id}/issue`)).status).toBe(403);
    const acc = await as("accounting");
    expect((await acc("POST", `/invoices/${inv.id}/issue`)).body.state).toBe("unpaid");
    expect((await acc("POST", `/invoices/${inv.id}/payments`, { paidOn: today(), amount: 125 })).body.state).toBe("paid");
    // The order itself tells an operator nothing about its invoices.
    const seen = (await op("GET", `/sales-orders/${o.id}`)).body;
    expect(seen.log.map((e: { action: string }) => e.action)).not.toContain("invoiced");
    expect(seen.lines[0]).toMatchObject({ quantityShipped: 10, invoiced: 0, toInvoice: 0 });
    expect((await acc("GET", `/sales-orders/${o.id}`)).body.log.map((e: { action: string }) => e.action)).toContain("invoiced");

    const other = await shop(env.app);
    expect((await other.call("GET", `/invoices/${inv.id}`)).status).toBe(404);
    expect((await other.call("POST", `/invoices/${inv.id}/credit`, { reason: "x", rebill: true })).status).toBe(404);
    expect((await other.call("POST", `/sales-orders/${o.id}/invoices`)).status).toBe(404);
    expect((await other.call("POST", `/invoices/${inv.id}/issue`)).status).toBe(404);
    expect((await other.call("POST", `/invoices/${inv.id}/payments`, { paidOn: today(), amount: 1 })).status).toBe(404);
    const theirs = await madeOrder(other.call);
    await theirs.ship(1);
    const second = await madeOrder(other.call);
    await second.ship(1);
    const t = (await other.call("POST", `/sales-orders/${theirs.id}/invoices`)).body;
    expect((await other.call("PUT", `/invoices/${t.id}`, put(t, { lines: [{ ...t.lines[0], salesOrderLineId: o.lineId }] }))).status).toBe(400);
    // Nor a line of another order of the same shop.
    expect((await other.call("PUT", `/invoices/${t.id}`, put(t, { lines: [{ ...t.lines[0], salesOrderLineId: second.lineId }] }))).status).toBe(400);
    expect((await other.call("GET", "/invoices")).body).toHaveLength(1);
  });
});
