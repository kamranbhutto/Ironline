import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, qs, type SalesOrderDetail, type SalesOrderSummary } from "../api.ts";
import { Box, Printer, Truck, Wallet } from "lucide-react";
import { FilesPanel, type FileRow } from "../components/Files.tsx";
import { useThumb } from "../thumbs.ts";
import { Badge, Button, Card, cx, DetailTitle, ErrorNote, InsetField, ListBar, Loading, MetricCard, Modal, MoreMenu, PageHeader, PillTabs, R, recordCard, SearchBox, StageTimeline, Status, TabPanel, Table, Td, ViewTabs } from "../components/ui.tsx";
import { date, isPast, label, money, moneyIn, num, unitPrice } from "../format.ts";
import { mayInvoice, useMakeInvoice } from "./Invoices.tsx";
import { locale, tr, trn, trJsx } from "../i18n/index.ts";

/** Sales orders; the Shipping menu opens the same list on the orders ready to ship. */
export function SalesOrdersPage({ shipping = false }: { shipping?: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState(shipping ? "ready" : "open");
  const nav = useNavigate();
  const list = useQuery({ queryKey: ["sales-orders", status, q], queryFn: () => api<SalesOrderSummary[]>(`/sales-orders${qs({ q, status })}`) });
  return (
    <>
      <PageHeader title={shipping ? tr("Shipping") : tr("Sales orders")} sub={shipping ? tr("Orders whose jobs are finished, ready to ship. Open one and click Ship.") : tr("Confirmed customer orders. Create them from won quotes.")} />
      <Card pad={false}>
        <ListBar>
          <ViewTabs views={[{ key: "open", label: tr("Open") }, { key: "confirmed", label: tr("Confirmed") }, { key: "in_production", label: tr("In production") }, { key: "ready", label: tr("Ready to ship") }, { key: "shipped", label: tr("Shipped") }, { key: "closed", label: tr("Closed") }, { key: "", label: tr("All") }]} value={status} onChange={setStatus} />
          <div className="ml-auto w-full sm:w-72">
            <SearchBox value={q} onChange={setQ} placeholder={tr("Search order, customer or PO")} />
          </div>
        </ListBar>
        {list.isLoading ? <Loading /> : (
          <Table head={[tr("Order"), tr("Customer"), tr("Customer PO"), tr("Ordered"), tr("Due"), R(tr("Value")), tr("Status")]} empty={tr("No sales orders. Convert a won quote to create one.")}>
            {(list.data ?? []).map((o) => (
              <tr key={o.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/sales-orders/${o.id}`)}>
                <Td className="font-medium">{o.number}</Td>
                <Td>{o.customerName}</Td>
                <Td className="text-muted">{o.customerPo ?? "—"}</Td>
                <Td>{date(o.orderDate)}</Td>
                <Td className={isPast(o.dueDate) && o.status !== "shipped" && o.status !== "closed" ? "text-bad" : ""}>{date(o.dueDate)}</Td>
                <Td right>{money(o.totalPrice)}</Td>
                <Td><Status value={o.status} text={orderStatusText(o.status)} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

export function SalesOrderPage({ role }: { role: string }) {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"lines" | "files" | "log">("lines");
  const [fileCount, setFileCount] = useState<number | undefined>();
  const so = useQuery({ queryKey: ["sales-order", id], queryFn: () => api<SalesOrderDetail>(`/sales-orders/${id}`) });
  const [shipOpen, setShipOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const setStatus = useMutation({
    mutationFn: (status: "closed" | "cancelled") => api<SalesOrderDetail>(`/sales-orders/${id}/status`, "POST", { status }),
    onSuccess: (o) => (qc.setQueryData(["sales-order", id], o), qc.invalidateQueries({ queryKey: ["sales-orders"] }), qc.invalidateQueries({ queryKey: ["jobs"] })),
  });
  const invoice = useMakeInvoice();
  const makeJob = useMutation({
    mutationFn: (lineId: string) => api(`/sales-order-lines/${lineId}/jobs`, "POST"),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["sales-order", id] }), qc.invalidateQueries({ queryKey: ["jobs"] })),
  });
  if (so.error) return <ErrorNote error={so.error} />;
  if (!so.data) return <Loading />;
  // The detail endpoint has no order-level due date: it is the earliest line due date.
  const due = so.data.dueDate ?? so.data.lines.map((l) => l.dueDate).filter((x): x is string => !!x).sort()[0] ?? null;
  const d = { ...so.data, dueDate: due };
  const open = d.status === "confirmed" || d.status === "in_production" || d.status === "ready";
  const late = open && isPast(d.dueDate);
  const jobs = d.lines.flatMap((l) => l.jobs);
  const jobsDone = jobs.filter((j) => j.status === "complete" || j.status === "closed").length;
  const ordered = d.lines.reduce((a, l) => a + l.quantity, 0);
  const shipped = d.lines.reduce((a, l) => a + l.quantityShipped, 0);
  const made = d.lines.reduce((a, l) => a + l.made, 0);
  const readyToShip = d.lines.reduce((a, l) => a + l.readyToShip, 0);
  const canInvoice = mayInvoice(role) && d.status !== "cancelled" && d.lines.some((l) => l.toInvoice > 0);
  const noJob = d.lines.filter((l) => !l.jobs.length).length;
  const daysLeft = d.dueDate ? Math.round((new Date(`${d.dueDate}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000) : null;
  const dates: Record<string, string | undefined> = { confirmed: date(d.orderDate) };
  // Deliveries, newest first, from the order's history.
  const shipments = d.log.filter((e) => e.entity === "sales_order" && e.action === "shipped");
  for (const e of d.log) if (e.entity === "sales_order" && e.action === "status" && typeof e.data.to === "string" && !dates[e.data.to]) dates[e.data.to] = date(e.createdAt);

  return (
    <>
      <DetailTitle
        parent={{ to: "/sales-orders", label: tr("Sales orders") }}
        title={d.number}
        badge={late ? <Status value="late" /> : <Status value={d.status} text={orderStatusText(d.status)} />}
        actions={
          <>
            {open && ordered > shipped && (
              <Button variant="primary" onClick={() => setShipOpen(true)} disabled={readyToShip <= 0} title={readyToShip <= 0 ? tr("Nothing made yet to ship. Parts can ship once their job is finished.") : undefined}>
                <Truck className="h-4 w-4" /> {tr("Ship")}
              </Button>
            )}
            {d.status === "shipped" && <Button variant={canInvoice ? "secondary" : "primary"} onClick={() => setStatus.mutate("closed")} disabled={setStatus.isPending}>{tr("Close order")}</Button>}
            {canInvoice && <Button variant={open && readyToShip > 0 ? "secondary" : "primary"} onClick={() => invoice.mutate(id)} disabled={invoice.isPending}><Wallet className="h-4 w-4" /> {tr("Make invoice")}</Button>}
            {shipments.length > 0 && <Button onClick={() => printSlip(d, shipments[0]!)}><Printer className="h-4 w-4" /> {tr("Packing slip")}</Button>}
            {open && shipped === 0 && <MoreMenu items={[{ label: tr("Cancel order"), danger: true, onClick: () => setConfirmCancel(true) }]} />}
          </>
        }
        sub={
          <>
            {d.customerName}
            {d.customerPo && <> · {tr("PO {po}", { po: d.customerPo })}</>}
            {d.quoteNumber && <> · {trJsx("from {quote}", { quote: <Link className="text-accent hover:underline" to={`/quotes/${d.quoteId}`}>{d.quoteNumber}</Link> })}</>}
          </>
        }
      />
      <ErrorNote error={makeJob.error ?? setStatus.error ?? invoice.error} />
      {open && readyToShip <= 0 && ordered > shipped && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl bg-panel-2 px-4 py-3 text-sm ring-1 ring-line">
          <Truck className="h-4 w-4 text-muted" />
          <span>{tr("Nothing to ship yet: parts can ship once their job is finished on the shop floor. Open the job below to see its material and progress.")}</span>
        </div>
      )}
      {d.status === "ready" && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl bg-ok-soft px-4 py-3 text-sm text-ok ring-1 ring-ok/30">
          <Truck className="h-4 w-4" /> <span className="text-ink">{tr("Every job on this order is finished. It is ready to ship.")}</span>
        </div>
      )}
      <ShipDialog open={shipOpen} order={d} onClose={() => setShipOpen(false)} />
      <Modal open={confirmCancel} title={tr("Cancel {number}?", { number: d.number })} onClose={() => setConfirmCancel(false)}>
        <p className="text-sm">{tr("The order is cancelled, and its jobs that have not started are cancelled too. This cannot be undone.")}</p>
        <ErrorNote error={setStatus.error} />
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setConfirmCancel(false)}>{tr("Keep the order")}</Button>
          <Button variant="primary" className="bg-bad" onClick={() => setStatus.mutate("cancelled", { onSuccess: () => setConfirmCancel(false) })} disabled={setStatus.isPending}>{tr("Cancel order")}</Button>
        </div>
      </Modal>

      <div className="mb-5 px-1">
        {d.status === "cancelled" ? (
          <div className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{tr("This order was cancelled.")}</div>
        ) : (
          <StageTimeline stages={SO_STAGES.map((s) => ({ ...s, label: tr(s.label) }))} current={d.status} dates={dates} />
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        <MetricCard label={tr("Order value")} value={money(d.totalPrice)} note={trn(d.lines.length, "{n} line", "{n} lines")} tone="accent" />
        <MetricCard
          label={tr("Jobs complete")}
          value={`${jobsDone} / ${jobs.length}`}
          tone={noJob ? "warn" : "ok"}
          badge={noJob ? <Badge tone="warn">{tr("{n} without a job", { n: noJob })}</Badge> : undefined}
          note={noJob ? tr("Create jobs to start production") : tr("Every line has a job")}
        />
        <MetricCard label={tr("Made")} value={`${num(made, 4)} / ${num(ordered, 4)}`} tone="line" note={ordered ? tr("{pct}% of the order", { pct: Math.round((made / ordered) * 100) }) : undefined} />
        <MetricCard label={tr("Shipped")} value={`${num(shipped, 4)} / ${num(ordered, 4)}`} tone="line" note={ordered ? tr("{pct}% shipped", { pct: Math.round((shipped / ordered) * 100) }) : undefined} />
        <MetricCard
          label={tr("Due")}
          value={date(d.dueDate)}
          tone={late ? "bad" : daysLeft != null && daysLeft <= 3 && open ? "warn" : "ok"}
          note={!open || daysLeft == null ? tr("Earliest line due date") : late ? trn(-daysLeft, "{n} day late", "{n} days late") : daysLeft === 0 ? tr("Due today") : trn(daysLeft, "{n} day left", "{n} days left")}
        />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <section className={recordCard}>
          <div className="text-[15px] font-medium">{d.customerName}</div>
          <div className="num mt-1 text-[28px] font-semibold leading-tight">{d.number}</div>
          <div className="mt-4 space-y-3">
            <InsetField label={tr("Status")} tone={late ? "bad" : open ? "ok" : undefined}>
              <div className="text-[17px] font-medium">{orderStatusText(d.status)}</div>
            </InsetField>
            <div className="grid grid-cols-2 gap-3">
              <InsetField label={tr("Customer PO")}><div className="text-[15px]">{d.customerPo ?? "—"}</div></InsetField>
              <InsetField label={tr("From quote")}>
                {d.quoteNumber ? <Link to={`/quotes/${d.quoteId}`} className="text-[15px] text-accent hover:underline">{d.quoteNumber}</Link> : <div className="text-[15px]">—</div>}
              </InsetField>
              <InsetField label={tr("Ordered")}><div className="num text-[15px]">{date(d.orderDate)}</div></InsetField>
              <InsetField label={tr("Due")} tone={late ? "bad" : undefined}><div className={cx("num text-[15px]", late && "text-bad")}>{date(d.dueDate)}</div></InsetField>
            </div>
            <InsetField label={tr("Customer")}>
              <Link to={`/customers/${d.customerId}`} className="text-[15px] text-accent hover:underline">{d.customerName}</Link>
            </InsetField>
            {d.invoices.length > 0 && (
              <InsetField label={tr("Invoices")}>
                <ul className="space-y-1.5">
                  {d.invoices.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center gap-2 text-[15px]">
                      <Link to={`/invoices/${v.id}`} className="num text-accent hover:underline">{v.number ?? tr("Draft")}</Link>
                      <Status value={v.state} />
                      <span className="num ml-auto text-sm">{moneyIn(v.currency, v.state === "credit_note" ? -v.total : v.total)}</span>
                    </li>
                  ))}
                </ul>
              </InsetField>
            )}
            {d.notes && (
              <InsetField label={tr("Notes")}><div className="whitespace-pre-wrap text-sm leading-relaxed">{d.notes}</div></InsetField>
            )}
          </div>
        </section>

        <TabPanel
          title={tr("Details")}
          tabs={
            <PillTabs
              tabs={[
                { key: "lines" as const, label: tr("Lines"), count: d.lines.length },
                { key: "files" as const, label: tr("Attachments"), count: fileCount },
                { key: "log" as const, label: tr("Log"), count: d.log.length },
              ]}
              value={tab}
              onChange={setTab}
            />
          }
        >
          {tab === "lines" && (
            <div className="space-y-3">
              {d.lines.map((l) => (
                <OrderLine key={l.id} l={l} open={["draft", "confirmed", "in_production", "ready"].includes(d.status)} onMakeJob={() => makeJob.mutate(l.id)} busy={makeJob.isPending} />
              ))}
              <div className="flex justify-end gap-4 pt-1 text-sm">
                <span className="text-muted">{tr("Order total")}</span>
                <span className="num font-semibold">{money(d.totalPrice)}</span>
              </div>
            </div>
          )}
          {tab === "files" && <FilesPanel entity="sales_order" entityId={d.id} onCount={setFileCount} height={440} />}
          {tab === "log" && (
            <ol className="space-y-3">
              {d.log.map((e) => (
                <li key={e.id} className="flex gap-3 text-sm">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden />
                  <div>
                    <div>{logText(e)}</div>
                    <div className="text-xs text-muted">
                      {new Date(e.createdAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}
                      {e.userName && ` · ${e.userName}`}
                    </div>
                  </div>
                </li>
              ))}
              {!d.log.length && <li className="py-8 text-center text-sm text-muted">{tr("Nothing recorded yet.")}</li>}
            </ol>
          )}
        </TabPanel>
      </div>
    </>
  );
}

const SO_STAGES = [
  { key: "confirmed", label: "Confirmed" },
  { key: "in_production", label: "In production" },
  { key: "ready", label: "Ready to ship" },
  { key: "shipped", label: "Shipped" },
  { key: "closed", label: "Closed" },
];

function logText(e: SalesOrderDetail["log"][number]) {
  const d = e.data;
  if (e.entity === "job") return e.action === "created" ? tr("Job {job} created", { job: e.jobNumber }) : tr("Job {job}: {from} → {to}", { job: e.jobNumber, from: label(String(d.from)), to: label(String(d.to)) });
  if (e.action === "created") return d.fromQuote ? tr("Order created from quote {quote}", { quote: String(d.fromQuote) }) : tr("Order created");
  if (e.action === "shipped") {
    const lines = (d.lines as { lineNo: number; quantity: number }[]).map((l) => tr("{qty} on line {line}", { qty: num(l.quantity, 4), line: l.lineNo })).join(", ");
    return d.note ? tr("Shipped {lines} ({note})", { lines, note: String(d.note) }) : tr("Shipped {lines}", { lines });
  }
  if (e.action === "status") return d.auto ? tr("{status} (all jobs finished)", { status: orderStatusText(String(d.to)) }) : tr("Order {from} → {to}", { from: orderStatusText(String(d.from)).toLowerCase(), to: orderStatusText(String(d.to)).toLowerCase() });
  if (e.action === "delivery_promise") {
    const toBuy = (d.toBuy as { part: string; quantity: number; arrival: string | null }[] | undefined) ?? [];
    const how = d.mode === "quoted" ? tr("as quoted") : d.mode === "manual" ? tr("date chosen by hand") : tr("calculated");
    const base = d.calculated ? tr("Due date set ({how}). Shop could ship on {date}.", { how, date: date(String(d.calculated)) }) : tr("Due date set ({how}). The delivery date could not be calculated.", { how });
    return toBuy.length ? `${base} ${tr("To buy: {list}", { list: toBuy.map((x) => `${num(x.quantity, 4)} ${x.part}${x.arrival ? ` (${date(x.arrival)})` : ""}`).join(", ") })}` : base;
  }
  if (e.action === "invoiced") return tr("Invoice {number} issued for {amount} with tax", { number: String(d.number), amount: money(Number(d.total)) });
  if (e.action === "credited") return tr("Invoice {invoice} cancelled by credit note {number}", { invoice: String(d.invoice), number: String(d.number) });
  if (e.action === "invoice_draft_deleted") return tr("Draft invoice deleted");
  if (e.action === "file_added") return tr("Added file {file}", { file: String(d.file) });
  if (e.action === "file_removed") return tr("Removed file {file}", { file: String(d.file) });
  return label(e.action);
}

/** One order line as a part card: thumbnail, part, quantity tiles and its jobs. */
function OrderLine({ l, open, onMakeJob, busy }: { l: SalesOrderDetail["lines"][number]; open: boolean; onMakeJob: () => void; busy: boolean }) {
  const files = useQuery({ queryKey: ["files", "item", l.itemId], queryFn: () => api<FileRow[]>(`/files?entity=item&entityId=${l.itemId}`), enabled: !!l.itemId });
  const thumb = useThumb((files.data ?? []).find((f) => f.kind === "cad" || f.kind === "mesh")?.id);
  const custom = !!l.partNumber && /^Q-\d+-\d+$/.test(l.partNumber);
  const late = l.quantityShipped < l.quantity && isPast(l.dueDate);
  return (
    <div className="rounded-xl ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-4 p-3">
        <div className="flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-panel-2">
          {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : <Box className="h-7 w-7 text-muted" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted">{tr("Line {n}", { n: l.lineNo })}</div>
          {l.itemId ? (
            <Link to={`/items/${l.itemId}`} className="num block truncate text-[17px] font-semibold hover:text-accent hover:underline">{l.partNumber}{l.revision && <span className="font-normal text-muted"> {tr("rev {rev}", { rev: l.revision })}</span>}</Link>
          ) : null}
          <div className={cx("truncate", l.itemId ? "text-muted" : "text-[17px] font-semibold")}>{l.description}</div>
          <span className={cx("mt-1 inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium", custom || !l.itemId ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent")}>{custom || !l.itemId ? tr("Custom") : tr("Catalogue part")}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Quantity", num(l.quantity, 4)],
            ["Unit price", unitPrice(l.unitPrice)],
            ["Total", money(l.unitPrice * l.quantity)],
            ["Due", date(l.dueDate)],
          ].map(([k, v]) => (
            <div key={k} className={cx("min-w-24 rounded-lg px-3 py-2 text-center", k === "Due" && late ? "bg-bad-soft text-bad" : "bg-panel-2")}>
              <div className="text-xs text-muted">{tr(k!)}</div>
              <div className="num mt-0.5 font-semibold">{v}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-2.5">
        {l.jobs.length ? (
          l.jobs.map((j) => {
            const pct = j.quantity ? Math.min(100, Math.round((j.quantityCompleted / j.quantity) * 100)) : 0;
            return (
              <Link key={j.id} to={`/jobs/${j.id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-1 hover:bg-panel-2">
                <span className="num font-medium">{j.number}</span>
                <Status value={j.status} />
                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-panel-2">
                  <span className={cx("block h-full", j.status === "in_progress" ? "bg-live" : "bg-ok")} style={{ width: `${pct}%` }} />
                </span>
                <span className="num text-xs text-muted">{tr("{done} / {total} made", { done: num(j.quantityCompleted, 4), total: num(j.quantity, 4) })}</span>
                {j.materialShort > 0 && ["planned", "released", "in_progress"].includes(j.status) && (
                  <span className="rounded-full bg-bad-soft px-2 py-0.5 text-xs font-medium text-bad">{trn(j.materialShort, "{n} material short", "{n} materials short")}</span>
                )}
              </Link>
            );
          })
        ) : (
          <>
            <span className="text-sm text-warn">{tr("No job yet")}</span>
            {open && <Button onClick={onMakeJob} disabled={busy}>{tr("Create job")}</Button>}
          </>
        )}
        <span className="num ml-auto text-xs text-muted">{tr("{n} shipped", { n: num(l.quantityShipped, 4) })}{l.invoiced > 0 && ` · ${tr("{n} invoiced", { n: num(l.invoiced, 4) })}`}</span>
      </div>
      {open && l.jobs.length > 0 && l.missing > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line bg-warn-soft px-3 py-2.5 text-sm">
          <span className="text-ink">{trn(l.missing, "{n} part is missing: the finished jobs made fewer good parts than ordered (scrap).", "{n} parts are missing: the finished jobs made fewer good parts than ordered (scrap).")}</span>
          <Button variant="primary" onClick={onMakeJob} disabled={busy}>{trn(l.missing, "Make the {n} missing part", "Make the {n} missing parts")}</Button>
        </div>
      )}
    </div>
  );
}

/** An order's status in words ("ready" means ready to ship). */
export const orderStatusText = (s: string) => (s === "ready" ? tr("Ready to ship") : label(s));

/** Record a delivery: how many of each line go out now (made and not yet shipped, by default). */
function ShipDialog({ open, order, onClose }: { open: boolean; order: SalesOrderDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const left = (l: SalesOrderDetail["lines"][number]) => l.readyToShip;
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  useEffect(() => {
    if (open) (setQty(Object.fromEntries(order.lines.map((l) => [l.id, String(left(l))]))), setNote(""));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const ship = useMutation({
    mutationFn: () =>
      api<SalesOrderDetail>(`/sales-orders/${order.id}/ship`, "POST", {
        lines: order.lines.map((l) => ({ lineId: l.id, quantity: Number(qty[l.id] || 0) })).filter((x) => x.quantity > 0),
        note: note.trim() || null,
      }),
    onSuccess: (o) => {
      qc.setQueryData(["sales-order", order.id], o);
      qc.invalidateQueries({ queryKey: ["sales-orders"] });
      const last = o.log.find((e) => e.entity === "sales_order" && e.action === "shipped");
      if (last) printSlip(o, last);
      onClose();
    },
  });
  const any = order.lines.some((l) => Number(qty[l.id] || 0) > 0);
  return (
    <Modal open={open} title={tr("Ship {number}", { number: order.number })} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), ship.mutate())}>
        <p className="text-sm text-muted">{tr("Enter how many of each line go out now. Only parts that were made can ship. A packing slip opens to print when you ship.")}</p>
        <Table head={[tr("Line"), R(tr("Ordered")), R(tr("Made")), R(tr("Shipped")), R(tr("Ship now"))]}>
          {order.lines.map((l) => (
            <tr key={l.id}>
              <Td><span className="font-medium">{l.partNumber ?? tr("Line {n}", { n: l.lineNo })}</span><div className="max-w-56 truncate text-xs text-muted">{l.description}</div></Td>
              <Td right>{num(l.quantity, 4)}</Td>
              <Td right>{num(l.made, 4)}</Td>
              <Td right>{num(l.quantityShipped, 4)}</Td>
              <Td right>
                <input type="number" min={0} max={left(l)} step="any" aria-label={tr("Ship now, line {n}", { n: l.lineNo })} value={qty[l.id] ?? ""} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} disabled={left(l) <= 0} className="num w-24 rounded-md bg-panel-2 px-2 py-1 text-right ring-1 ring-line" />
              </Td>
            </tr>
          ))}
        </Table>
        <label className="block text-sm">
          <span className="mb-1 block text-[13px] font-medium text-muted">{tr("Note (carrier, tracking number…)")}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="w-full rounded-lg bg-panel-2 px-3 py-2 ring-1 ring-line" />
        </label>
        <ErrorNote error={ship.error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!any || ship.isPending}><Truck className="h-4 w-4" /> {ship.isPending ? tr("Shipping…") : tr("Ship")}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** A printable packing slip for one delivery. */
function printSlip(o: SalesOrderDetail, shipment: SalesOrderDetail["log"][number]) {
  const w = window.open("", "_blank", "width=900,height=900");
  if (!w) return;
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const sent = (shipment.data.lines as { lineNo: number; quantity: number }[]) ?? [];
  const rows = sent
    .map((s) => {
      const l = o.lines.find((x) => x.lineNo === s.lineNo);
      return `<tr><td>${s.lineNo}</td><td>${esc(l?.partNumber ?? "")}${l?.revision ? ` ${esc(tr("rev {rev}", { rev: l.revision }))}` : ""}</td><td>${esc(l?.description ?? "")}</td><td class="r">${esc(num(l?.quantity ?? 0, 4))}</td><td class="r"><b>${esc(num(s.quantity, 4))}</b></td><td class="r">${esc(num(Math.max(0, (l?.quantity ?? 0) - (l?.quantityShipped ?? 0)), 4))}</td></tr>`;
    })
    .join("");
  w.document.write(`<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><title>${esc(tr("Packing slip {number}", { number: o.number }))}</title>
<style>@page{size:A4;margin:14mm}body{font:12px system-ui,sans-serif;color:#111}h1{font-size:22px;margin:0}.m{color:#555}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left}th{font-size:11px;color:#555}.r{text-align:right}.g{display:flex;justify-content:space-between;gap:24px;margin-top:14px}.sig{margin-top:48px;display:flex;gap:40px}.sig div{flex:1;border-top:1px solid #999;padding-top:4px;color:#555}</style></head><body>
<h1>${esc(tr("Packing slip"))}</h1><div class="m">${esc(tr("Order {number}", { number: o.number }))}${o.customerPo ? ` · ${esc(tr("Your PO {po}", { po: o.customerPo }))}` : ""} · ${esc(tr("Shipped {date}", { date: new Date(shipment.createdAt).toLocaleDateString(locale()) }))}</div>
<div class="g"><div><b>${esc(tr("Ship to"))}</b><br>${esc(o.customerName)}</div><div>${shipment.data.note ? `<b>${esc(tr("Note"))}</b><br>${esc(shipment.data.note)}` : ""}</div></div>
<table><thead><tr><th>#</th><th>${esc(tr("Part"))}</th><th>${esc(tr("Description"))}</th><th class="r">${esc(tr("Ordered"))}</th><th class="r">${esc(tr("This delivery"))}</th><th class="r">${esc(tr("Still to come"))}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="sig"><div>${esc(tr("Packed by"))}</div><div>${esc(tr("Received by"))}</div></div></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
