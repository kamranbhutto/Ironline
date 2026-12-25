/** Invoices: what is left to invoice, what customers owe, and one invoice or credit note. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Plus, Printer, Trash2, Wallet } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { invoiceTotals, lineAmount, PAYMENT_METHODS } from "@ironline/shared";
import { api, qs, type InvoiceDetail, type InvoiceRow, type InvoiceSummary, type Me, type OrderToInvoice } from "../api.ts";
import { Button, Card, cx, DetailTitle, ErrorNote, Field, InsetField, Input, ListBar, Loading, MetricCard, Modal, MoreMenu, PageHeader, R, recordCard, SearchBox, Select, Status, Table, Td, Textarea, ViewTabs } from "../components/ui.tsx";
import { date, money, moneyIn, num, todayIso } from "../format.ts";
import { locale, tr, trn, trJsx } from "../i18n/index.ts";
import { printInvoice } from "../printDocs.ts";

/** Roles that may make invoices and record payments (the server checks this too). */
export const mayInvoice = (role: string) => ["owner", "admin", "accounting"].includes(role);

const METHOD: Record<string, string> = { bank_transfer: "Bank transfer", card: "Card", cash: "Cash", check: "Bank check", other: "Other" };

const useRefresh = () => {
  const qc = useQueryClient();
  return () => ["invoices", "invoice-summary", "to-invoice", "sales-order", "customer"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
};

/** Make a draft for everything shipped on an order and open it. */
export function useMakeInvoice() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (orderId: string) => api<InvoiceDetail>(`/sales-orders/${orderId}/invoices`, "POST"),
    onSuccess: (v) => (qc.setQueryData(["invoice", v.id], v), refresh(), nav(`/invoices/${v.id}`)),
  });
}

// ── List ────────────────────────────────────────────────────────────────────

export function InvoicesPage({ me }: { me: Me }) {
  const [sp, setSp] = useSearchParams();
  const view = sp.get("view") ?? "waiting";
  const [q, setQ] = useState("");
  const nav = useNavigate();
  const make = useMakeInvoice();
  const isList = view !== "waiting" && view !== "owing";
  const sum = useQuery({ queryKey: ["invoice-summary"], queryFn: () => api<InvoiceSummary>("/invoices/summary") });
  const waiting = useQuery({ queryKey: ["to-invoice"], queryFn: () => api<OrderToInvoice[]>("/invoices/to-invoice"), enabled: view === "waiting" });
  const list = useQuery({ queryKey: ["invoices", view, q], queryFn: () => api<InvoiceRow[]>(`/invoices${qs({ status: view === "all" ? "" : view, q })}`), enabled: isList });
  const s = sum.data;
  return (
    <>
      <PageHeader title={tr("Invoicing")} sub={tr("Invoice what you shipped, and see what customers still owe you.")} />
      <ErrorNote error={sum.error ?? make.error} />
      {s && (
        <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
          <MetricCard to="/invoices?view=waiting" label={tr("To invoice")} value={money(s.toInvoice.value)} tone={s.toInvoice.orders ? "accent" : "line"} note={trn(s.toInvoice.orders, "{n} order shipped, not invoiced", "{n} orders shipped, not invoiced")} />
          <MetricCard to="/invoices?view=open" label={tr("Not paid")} value={money(s.unpaid)} tone="line" note={trn(s.owing.filter((o) => o.balance + o.payBack > 0).length, "{n} customer", "{n} customers")} />
          <MetricCard to="/invoices?view=overdue" label={tr("Overdue")} value={money(s.overdue)} tone={s.overdue > 0 ? "bad" : "ok"} note={s.overdue > 0 ? tr("Past the due date") : tr("Nothing is late")} />
          <MetricCard label={tr("Money received")} value={money(s.received30)} tone="ok" note={tr("In the last 30 days")} />
        </div>
      )}
      <Card pad={false}>
        <ListBar>
          <ViewTabs
            views={[
              { key: "waiting", label: tr("To invoice") }, { key: "draft", label: s?.drafts ? `${tr("Drafts")} (${s.drafts})` : tr("Drafts") }, { key: "open", label: tr("Not paid") }, { key: "overdue", label: tr("Overdue") },
              { key: "paid", label: tr("All paid") }, { key: "credits", label: tr("Credit notes") }, { key: "all", label: tr("All") }, { key: "owing", label: tr("Who owes what") },
            ]}
            value={view}
            onChange={(v) => setSp({ view: v }, { replace: true })}
          />
          {isList && <div className="ml-auto w-full sm:w-72"><SearchBox value={q} onChange={setQ} placeholder={tr("Search invoice, customer or order")} /></div>}
        </ListBar>
        {view === "waiting" && (waiting.isLoading ? <Loading /> : (
          <Table head={[tr("Order"), tr("Customer"), tr("Customer PO"), R(tr("Parts")), R(tr("Value before tax")), ""]} empty={tr("Everything you shipped is invoiced. New deliveries show up here.")}>
            {(waiting.data ?? []).map((o) => (
              <tr key={o.id}>
                <Td className="font-medium"><Link to={`/sales-orders/${o.id}`} className="text-accent hover:underline">{o.number}</Link></Td>
                <Td>{o.customerName}</Td>
                <Td className="text-muted">{o.customerPo ?? "—"}</Td>
                <Td right>{num(o.parts, 4)}</Td>
                <Td right>{money(o.value)}</Td>
                <Td right>{mayInvoice(me.role) && <Button variant="primary" disabled={make.isPending} onClick={() => make.mutate(o.id)}>{tr("Make invoice")}</Button>}</Td>
              </tr>
            ))}
          </Table>
        ))}
        {view === "owing" && s && (
          <Table head={[tr("Customer"), R(tr("Not due yet")), R(tr("1–30 days late")), R(tr("31–60 days late")), R(tr("Over 60 days late")), R(tr("To pay back")), R(tr("Total owed"))]} empty={tr("Nobody owes you anything.")}>
            {s.owing.map((o) => (
              <tr key={o.customerId}>
                <Td className="font-medium"><Link to={`/customers/${o.customerId}`} className="text-accent hover:underline">{o.customerName}</Link></Td>
                <Td right>{money(o.notDue)}</Td>
                {[o.d30, o.d60, o.older].map((n, i) => <Td key={i} right className={n > 0 ? "text-bad" : "text-muted"}>{money(n)}</Td>)}
                <Td right className={o.payBack ? "" : "text-muted"}>{money(-o.payBack)}</Td>
                <Td right className="font-semibold">{money(o.balance)}</Td>
              </tr>
            ))}
          </Table>
        )}
        {isList && (list.isLoading ? <Loading /> : list.error ? <div className="p-4"><ErrorNote error={list.error} /></div> : (
          <Table head={[tr("Number"), tr("Customer"), tr("Order"), tr("Date"), tr("Due"), R(tr("Total")), R(tr("Still to pay")), tr("Status")]} empty={tr("No invoices here.")}>
            {(list.data ?? []).map((v) => (
              <tr key={v.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/invoices/${v.id}`)}>
                <Td className="num font-medium">{v.number ?? tr("Draft")}</Td>
                <Td>{v.customerName}</Td>
                <Td className="num text-muted">{v.orderNumber}</Td>
                <Td>{date(v.issueDate)}</Td>
                <Td className={v.state === "overdue" ? "text-bad" : ""}>{v.kind === "credit" ? "—" : date(v.dueDate)}</Td>
                <Td right>{moneyIn(v.currency, v.kind === "credit" ? -v.total : v.total)}</Td>
                <Td right className={v.balance ? "" : "text-muted"}>{v.balance ? moneyIn(v.currency, v.balance) : "—"}</Td>
                <Td><Status value={v.state} /></Td>
              </tr>
            ))}
          </Table>
        ))}
      </Card>
    </>
  );
}

// ── One invoice ─────────────────────────────────────────────────────────────

type DraftLine = { key: number; salesOrderLineId: string | null; description: string; quantity: string; unitPrice: string; max: number | null };
type Draft = { taxRate: string; termsDays: string; notes: string; lines: DraftLine[] };
let lineKey = 0;
const toDraft = (v: InvoiceDetail): Draft => ({
  taxRate: String(v.taxRate), termsDays: String(v.termsDays), notes: v.notes ?? "",
  lines: v.lines.map((l) => ({ key: ++lineKey, salesOrderLineId: l.salesOrderLineId, description: l.description, quantity: String(l.quantity), unitPrice: String(l.unitPrice), max: l.max })),
});
const toBody = (d: Draft) => ({
  taxRate: Number(d.taxRate || 0), termsDays: Number(d.termsDays || 0), notes: d.notes.trim() || null,
  lines: d.lines.map((l) => ({ salesOrderLineId: l.salesOrderLineId, description: l.description, quantity: Number(l.quantity || 0), unitPrice: Number(l.unitPrice || 0) })),
});

export function InvoicePage({ me }: { me: Me }) {
  const { id = "" } = useParams();
  const inv = useQuery({ queryKey: ["invoice", id], queryFn: () => api<InvoiceDetail>(`/invoices/${id}`) });
  if (inv.error) return <ErrorNote error={inv.error} />;
  if (!inv.data) return <Loading />;
  return <Invoice key={inv.data.id} v={inv.data} me={me} />;
}

function Invoice({ v, me }: { v: InvoiceDetail; me: Me }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const refresh = useRefresh();
  const mine = mayInvoice(me.role);
  const draft = v.state === "draft";
  const edit = draft && mine;
  const credit = v.kind === "credit";
  const cash = (n: number) => moneyIn(v.currency, n);
  const [f, setF] = useState<Draft>(() => toDraft(v));
  const [dialog, setDialog] = useState<"issue" | "delete" | "credit" | "pay" | null>(null);
  const take = (next: InvoiceDetail) => (qc.setQueryData(["invoice", next.id], next), refresh());
  const body = toBody(f);
  const dirty = edit && JSON.stringify(body) !== JSON.stringify(toBody(toDraft(v)));
  const totals = draft ? invoiceTotals(body.lines, body.taxRate) : v;

  const save = useMutation({ mutationFn: () => api<InvoiceDetail>(`/invoices/${v.id}`, "PUT", body), onSuccess: (n) => (take(n), setF(toDraft(n))) });
  const issue = useMutation({
    mutationFn: async () => {
      if (dirty) await api(`/invoices/${v.id}`, "PUT", body);
      return api<InvoiceDetail>(`/invoices/${v.id}/issue`, "POST");
    },
    onSuccess: (n) => (save.reset(), take(n), setDialog(null)),
  });
  const del = useMutation({ mutationFn: () => api(`/invoices/${v.id}`, "DELETE"), onSuccess: () => (refresh(), nav("/invoices")) });
  const unpay = useMutation({ mutationFn: (pid: string) => api<InvoiceDetail>(`/invoices/${v.id}/payments/${pid}`, "DELETE"), onSuccess: take });

  const setLine = (key: number, change: Partial<DraftLine>) => setF({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) });
  const missing = !draft ? [] : [
    !v.seller.address && { text: tr("your shop's address"), to: "/settings" },
    !v.seller.paymentInfo && { text: tr("your bank details"), to: "/settings" },
    !v.billTo.address && { text: tr("the customer's address"), to: `/customers/${v.customerId}` },
  ].filter((x): x is { text: string; to: string } => !!x);
  const title = v.number ?? tr("Draft invoice");

  return (
    <>
      <DetailTitle
        parent={{ to: "/invoices", label: tr("Invoicing") }}
        title={title}
        badge={<Status value={v.state} />}
        sub={<><Link to={`/customers/${v.customerId}`} className="hover:underline">{v.billTo.name}</Link> · <Link to={`/sales-orders/${v.salesOrderId}`} className="text-accent hover:underline">{v.orderNumber}</Link>{v.customerPo && <> · {tr("PO {po}", { po: v.customerPo })}</>}</>}
        actions={
          <>
            {edit && <Button variant="primary" onClick={() => (issue.reset(), setDialog("issue"))} disabled={!f.lines.length || issue.isPending}><Check className="h-4 w-4" /> {tr("Issue invoice")}</Button>}
            {edit && <Button onClick={() => save.mutate()} disabled={!dirty || !f.lines.length || save.isPending}>{save.isPending ? tr("Saving…") : tr("Save draft")}</Button>}
            {!draft && mine && !credit && v.balance !== 0 && <Button variant="primary" onClick={() => setDialog("pay")}><Wallet className="h-4 w-4" /> {v.balance < 0 ? tr("Record money paid back") : tr("Record payment")}</Button>}
            <Button onClick={() => printInvoice(v)} disabled={dirty} title={dirty ? tr("Save the draft first") : undefined}><Printer className="h-4 w-4" /> {tr("Print or save as PDF")}</Button>
            {mine && <MoreMenu items={[
              ...(draft ? [{ label: tr("Delete draft"), danger: true, onClick: () => setDialog("delete") }] : []),
              ...(!draft && !credit && !v.creditId ? [{ label: tr("Cancel with a credit note"), danger: true, onClick: () => setDialog("credit") }] : []),
            ]} />}
          </>
        }
      />
      <ErrorNote error={save.error ?? unpay.error} />
      {missing.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-warn-soft px-4 py-3 text-sm ring-1 ring-warn/30">
          <AlertTriangle className="h-4 w-4 text-warn" /> {tr("Missing on this invoice:")}
          {missing.map((m, i) => <span key={m.text}><Link to={m.to} className="text-accent underline">{m.text}</Link>{i < missing.length - 1 && ","}</span>)}
        </div>
      )}
      {credit && <Banner>{trJsx("This credit note cancels invoice {number}.", { number: <Link className="text-accent hover:underline" to={`/invoices/${v.creditOfId}`}>{v.creditOfNumber}</Link> })} {v.rebill ? tr("Its parts can be invoiced again.") : tr("Its parts will not be invoiced again.")}</Banner>}
      {v.creditId && <Banner>{trJsx("Cancelled by credit note {number}.", { number: <Link className="text-accent hover:underline" to={`/invoices/${v.creditId}`}>{v.creditNumber}</Link> })} {v.balance < 0 && tr("The customer had already paid {amount}: pay it back and record it here.", { amount: cash(-v.balance) })}</Banner>}

      <div className="grid gap-5 xl:grid-cols-[340px_minmax(0,1fr)]">
        <section className={cx(recordCard, "self-start")}>
          <div className="text-sm text-muted">{draft || credit ? tr("Total") : v.balance < 0 ? tr("To pay back") : tr("Still to pay")}</div>
          <div className={cx("num text-[28px] font-semibold leading-tight", v.state === "overdue" && "text-bad")}>{cash(draft || credit ? totals.total : Math.abs(v.balance))}</div>
          <div className="mt-4 space-y-3">
            <InsetField label={tr("Invoice to")}>
              <div className="text-[15px] font-medium">{v.billTo.name}</div>
              <div className="whitespace-pre-line text-sm text-muted">{v.billTo.address || "—"}{v.billTo.taxId && `\n${v.billTo.taxId}`}</div>
            </InsetField>
            {!draft && (
              <div className="grid grid-cols-2 gap-3">
                <InsetField label={tr("Date")}><div className="num text-[15px]">{date(v.issueDate)}</div></InsetField>
                {!credit && <InsetField label={tr("Due")} tone={v.state === "overdue" ? "bad" : undefined}><div className="num text-[15px]">{date(v.dueDate)}</div></InsetField>}
              </div>
            )}
            {edit && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={tr("Tax %")}><Input type="number" min={0} max={100} step="any" value={f.taxRate} onChange={(e) => setF({ ...f, taxRate: e.target.value })} /></Field>
                <Field label={tr("Pay within (days)")}><Input type="number" min={0} max={365} value={f.termsDays} onChange={(e) => setF({ ...f, termsDays: e.target.value })} /></Field>
              </div>
            )}
            {edit
              ? <Field label={tr("Note on the invoice")}><Textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
              : v.notes && <InsetField label={credit ? tr("Reason") : tr("Note")}><div className="whitespace-pre-wrap text-sm">{v.notes}</div></InsetField>}
          </div>
        </section>

        <div className="min-w-0 space-y-5">
          <Card title={tr("Lines")} pad={false} actions={edit && <Button onClick={() => setF({ ...f, lines: [...f.lines, { key: ++lineKey, salesOrderLineId: null, description: "", quantity: "1", unitPrice: "", max: null }] })}><Plus className="h-4 w-4" /> {tr("Add transport, discount or other")}</Button>}>
            {edit ? <EditLines lines={f.lines} set={setLine} remove={(k) => setF({ ...f, lines: f.lines.filter((l) => l.key !== k) })} cash={cash} /> : (
              <Table head={[tr("Description"), R(tr("Quantity")), R(tr("Unit price")), R(tr("Total"))]}>
                {v.lines.map((l) => (
                  <tr key={l.id}>
                    <Td className="whitespace-normal">{l.description}</Td><Td right>{num(l.quantity, 4)}</Td><Td right>{unitPrice(v.currency, l.unitPrice)}</Td><Td right>{cash(l.amount)}</Td>
                  </tr>
                ))}
              </Table>
            )}
            <dl className="num ml-auto grid w-full max-w-xs grid-cols-2 gap-y-1 px-4 py-4 text-right text-sm">
              <dt className="text-muted">{tr("Total before tax")}</dt><dd>{cash(totals.subtotal)}</dd>
              <dt className="text-muted">{tr("Tax {pct} %", { pct: num(draft ? body.taxRate : v.taxRate, 4) })}</dt><dd>{cash(totals.tax)}</dd>
              <dt className="text-base font-semibold">{tr("Total")}</dt><dd className="text-base font-semibold">{cash(totals.total)}</dd>
            </dl>
          </Card>

          {!draft && !credit && (
            <Card title={tr("Payments")} pad={false}>
              <Table head={[tr("Date"), tr("How"), tr("Reference"), R(tr("Amount")), ""]} empty={tr("No payment recorded yet.")}>
                {v.payments.map((p) => (
                  <tr key={p.id}>
                    <Td>{date(p.paidOn)}</Td><Td>{tr(METHOD[p.method] ?? "Other")}{p.amount < 0 && ` (${tr("paid back")})`}</Td><Td className="text-muted">{p.reference ?? "—"}</Td><Td right>{cash(p.amount)}</Td>
                    <Td right>{mine && <Button variant="ghost" disabled={unpay.isPending} onClick={() => unpay.mutate(p.id)}>{tr("Remove")}</Button>}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}

          <Card title={tr("Log")}>
            <ol className="space-y-3">
              {v.log.map((e) => (
                <li key={e.id} className="text-sm">
                  <div>{logText(e, cash)}</div>
                  <div className="text-xs text-muted">{new Date(e.createdAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}{e.userName && ` · ${e.userName}`}</div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      <Modal open={dialog === "issue"} title={tr("Issue this invoice?")} onClose={() => setDialog(null)}>
        <p className="text-sm">{tr("It gets its number and today's date, for {amount}. After that it cannot be changed or deleted, only cancelled with a credit note.", { amount: cash(totals.total) })}</p>
        {missing.length > 0 && <p className="mt-2 text-sm text-warn">{tr("Still missing: {list}.", { list: missing.map((m) => m.text).join(", ") })}</p>}
        <ErrorNote error={issue.error} />
        <Buttons onClose={() => setDialog(null)}><Button variant="primary" onClick={() => issue.mutate()} disabled={issue.isPending}>{tr("Issue invoice")}</Button></Buttons>
      </Modal>
      <Modal open={dialog === "delete"} title={tr("Delete this draft?")} onClose={() => setDialog(null)}>
        <p className="text-sm">{tr("Its parts go back to the list of what is left to invoice.")}</p>
        <ErrorNote error={del.error} />
        <Buttons onClose={() => setDialog(null)}><Button variant="danger" onClick={() => del.mutate()} disabled={del.isPending}>{tr("Delete draft")}</Button></Buttons>
      </Modal>
      {dialog === "credit" && <CreditDialog v={v} cash={cash} onClose={() => setDialog(null)} onDone={(n) => (take(n), nav(`/invoices/${n.id}`))} />}
      {dialog === "pay" && <PayDialog v={v} cash={cash} onClose={() => setDialog(null)} onDone={(n) => (take(n), setDialog(null))} />}
    </>
  );
}

/** A unit price keeps its smaller decimals when it has them (0.035 for a clip). */
export const unitPrice = (currency: string, n: number) => moneyIn(currency, n, Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 ? 4 : 2);

const Banner = ({ children }: { children: ReactNode }) => <div className="mb-4 rounded-xl bg-panel-2 px-4 py-3 text-sm ring-1 ring-line">{children}</div>;
const Buttons = ({ children, onClose }: { children: ReactNode; onClose: () => void }) => <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>{tr("Cancel")}</Button>{children}</div>;

function EditLines({ lines, set, remove, cash }: { lines: DraftLine[]; set: (key: number, c: Partial<DraftLine>) => void; remove: (key: number) => void; cash: (n: number) => string }) {
  return (
    <Table head={[tr("Description"), R(tr("Quantity")), R(tr("Unit price")), R(tr("Total")), ""]} empty={tr("Add at least one line.")}>
      {lines.map((l, i) => {
        const over = l.max != null && Number(l.quantity) > l.max;
        return (
          <tr key={l.key}>
            <Td className="min-w-64"><Input aria-label={tr("Description, line {n}", { n: i + 1 })} value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} placeholder={l.salesOrderLineId ? undefined : tr("Transport")} /></Td>
            <Td right className="min-w-32">
              <Input aria-label={tr("Quantity, line {n}", { n: i + 1 })} type="number" min={0} step="any" className={cx("text-right", over && "border-bad")} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} />
              {l.max != null && <div className={cx("mt-0.5 text-xs", over ? "text-bad" : "text-muted")}>{tr("{n} shipped, not invoiced", { n: num(l.max, 4) })}</div>}
            </Td>
            <Td right className="min-w-32"><Input aria-label={tr("Unit price, line {n}", { n: i + 1 })} type="number" step="any" className="text-right" value={l.unitPrice} onChange={(e) => set(l.key, { unitPrice: e.target.value })} title={l.salesOrderLineId ? undefined : tr("A minus amount is a discount")} /></Td>
            <Td right>{cash(lineAmount({ quantity: Number(l.quantity || 0), unitPrice: Number(l.unitPrice || 0) }))}</Td>
            <Td right><Button variant="ghost" aria-label={tr("Remove line {n}", { n: i + 1 })} onClick={() => remove(l.key)}><Trash2 className="h-4 w-4" /></Button></Td>
          </tr>
        );
      })}
    </Table>
  );
}

function CreditDialog({ v, cash, onClose, onDone }: { v: InvoiceDetail; cash: (n: number) => string; onClose: () => void; onDone: (v: InvoiceDetail) => void }) {
  const [reason, setReason] = useState("");
  const [rebill, setRebill] = useState(true);
  const go = useMutation({ mutationFn: () => api<InvoiceDetail>(`/invoices/${v.id}/credit`, "POST", { reason, rebill }), onSuccess: onDone });
  return (
    <Modal open title={tr("Cancel {number}?", { number: v.number })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), go.mutate())}>
        <p className="text-sm">{tr("A credit note for the whole {amount} is issued. Send it to the customer. This cannot be undone.", { amount: cash(v.total) })}</p>
        <Field label={tr("Reason, printed on the credit note")}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required autoFocus /></Field>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={rebill} onChange={(e) => setRebill(e.target.checked)} /><span>{tr("Invoice these parts again")}<span className="block text-xs text-muted">{tr("Untick when the customer sent them back or does not pay for them.")}</span></span></label>
        <ErrorNote error={go.error} />
        <Buttons onClose={onClose}><Button type="submit" variant="danger" disabled={!reason.trim() || go.isPending}>{tr("Issue credit note")}</Button></Buttons>
      </form>
    </Modal>
  );
}

function PayDialog({ v, cash, onClose, onDone }: { v: InvoiceDetail; cash: (n: number) => string; onClose: () => void; onDone: (v: InvoiceDetail) => void }) {
  const back = v.balance < 0;
  const [f, setF] = useState({ amount: String(Math.abs(v.balance)), paidOn: todayIso(), method: "bank_transfer", reference: "" });
  const go = useMutation({ mutationFn: () => api<InvoiceDetail>(`/invoices/${v.id}/payments`, "POST", { ...f, amount: Number(f.amount || 0) * (back ? -1 : 1) }), onSuccess: onDone });
  return (
    <Modal open title={back ? tr("Money paid back") : tr("Payment received")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), go.mutate())}>
        <p className="text-sm text-muted">{back ? tr("{amount} to pay back. This only records it; the app moves no money.", { amount: cash(-v.balance) }) : tr("{amount} still to pay. This only records it; the app moves no money.", { amount: cash(v.balance) })}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr("Amount")}><Input type="number" min={0.01} step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required autoFocus /></Field>
          <Field label={tr("Date")}><Input type="date" value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} required /></Field>
          <Field label={tr("How")}><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{tr(METHOD[m]!)}</option>)}</Select></Field>
          <Field label={tr("Reference (optional)")}><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={200} /></Field>
        </div>
        <ErrorNote error={go.error} />
        <Buttons onClose={onClose}><Button type="submit" variant="primary" disabled={go.isPending}>{tr("Save")}</Button></Buttons>
      </form>
    </Modal>
  );
}

function logText(e: InvoiceDetail["log"][number], cash: (n: number) => string) {
  const d = e.data as { order?: string; number?: string; amount?: number; reason?: string };
  switch (e.action) {
    case "created": return tr("Draft made from order {order}", { order: d.order });
    case "issued": return tr("Issued as {number}", { number: d.number });
    case "credited": return tr("Cancelled by credit note {number}: {reason}", { number: d.number, reason: d.reason });
    case "payment": return tr("Payment of {amount} recorded", { amount: cash(d.amount ?? 0) });
    case "payment_removed": return tr("Payment of {amount} removed", { amount: cash(d.amount ?? 0) });
    default: return e.action;
  }
}
