import { useUnsaved } from "../components/Unsaved.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Boxes, RefreshCw, ChevronDown, ChevronRight, ChevronUp, HardHat, Lock, Pencil, Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, qs, type JobDetail, type JobSummary, type Me } from "../api.ts";
import { QualityTab, ReportTab } from "../components/JobQuality.tsx";
import { FilesPanel, pollWhilePreparing, type FileRow } from "../components/Files.tsx";
import { useThumb } from "../thumbs.ts";
import { printTraveler } from "../printDocs.ts";
import { printLabel } from "../printLabel.ts";
import { Button, ButtonLink, Card, cx, MoreMenu, ErrorNote, InsetField, insetControl, ListBar, Loading, PageHeader, PillTabs, SearchBox, StageTimeline, Status, Table, Td, VarianceCard, ViewTabs, R } from "../components/ui.tsx";
import { date, isPast, label, money, num } from "../format.ts";
import { locale, tr, trJsx, trn, trStatus, trc } from "../i18n/index.ts";

const OPEN = ["planned", "released", "in_progress"];
const VIEWS = [
  { key: "open", label: "Open" },
  { key: "late", label: "Late" },
  { key: "planned", label: "Planned" },
  { key: "in_progress", label: "In progress" },
  { key: "complete", label: "Complete" },
  { key: "", label: "All" },
];

export function JobsPage() {
  const [q, setQ] = useState("");
  const [view, setView] = useState("open");
  const nav = useNavigate();
  const status = view === "late" ? "open" : view;
  const list = useQuery({ queryKey: ["jobs", status, q], queryFn: () => api<JobSummary[]>(`/jobs${qs({ q, status })}`) });
  const rows = (list.data ?? []).filter((j) => view !== "late" || isPast(j.dueDate));
  return (
    <>
      <PageHeader
        title={tr("Jobs")}
        sub={tr("Work orders on the shop floor, soonest due first")}
        actions={
          <>
            <ButtonLink to="/floor/board">{tr("Schedule board")}</ButtonLink>
            <ButtonLink to="/floor" variant="primary">
              <HardHat className="h-4 w-4" /> {tr("Shop floor")}
            </ButtonLink>
          </>
        }
      />
      <Card pad={false}>
        <ListBar>
          <ViewTabs views={VIEWS.map((x) => ({ ...x, label: tr(x.label) }))} value={view} onChange={setView} />
          <div className="ml-auto w-full sm:w-72">
            <SearchBox value={q} onChange={setQ} placeholder={tr("Search job, part or customer")} />
          </div>
        </ListBar>
        {list.isLoading ? (
          <Loading />
        ) : (
          <Table head={[tr("Job"), tr("Customer"), R(tr("Qty")), tr("Due"), tr("Progress"), R(tr("Est. cost")), R(tr("Actual")), tr("Status")]} empty={view === "late" ? tr("No late jobs.") : tr("No jobs here. Jobs are created from sales orders.")}>
            {rows.map((j) => {
              const late = OPEN.includes(j.status) && isPast(j.dueDate);
              const pct = j.operationsTotal ? Math.round((j.operationsDone / j.operationsTotal) * 100) : 0;
              return (
                <tr key={j.id} className="cursor-pointer hover:bg-panel-2/60" onClick={() => nav(`/jobs/${j.id}`)}>
                  <Td>
                    <div className="font-medium">{j.number}</div>
                    <div className="max-w-64 truncate text-xs text-muted">{j.description}</div>
                  </Td>
                  <Td>
                    <div>{j.customerName ?? tr("Stock")}</div>
                    <div className="text-xs text-muted">{j.salesOrderNumber}</div>
                  </Td>
                  <Td right>{num(j.quantity, 4)}</Td>
                  <Td className={late ? "font-medium text-bad" : ""}>{date(j.dueDate)}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-panel-2">
                        <div className={cx("h-full", j.status === "in_progress" ? "bg-live" : "bg-accent")} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="num text-xs text-muted">{j.operationsDone}/{j.operationsTotal}</span>
                    </div>
                  </Td>
                  <Td right>{money(j.estimatedCost)}</Td>
                  <Td right className={j.actualCost > j.estimatedCost ? "text-bad" : "text-muted"}>{j.actualCost ? money(j.actualCost) : "—"}</Td>
                  <Td><Status value={late ? "late" : j.status} /></Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </>
  );
}

const STAGES = [
  { key: "planned", label: "Planned" },
  { key: "released", label: "Released" },
  { key: "in_progress", label: "In progress" },
  { key: "complete", label: "Complete" },
  { key: "closed", label: "Closed" },
];


const LOG_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  created: () => tr("Job created"),
  status: (d) => tr("Status changed from {from} to {to}", { from: trStatus(String(d.from)).toLowerCase(), to: trStatus(String(d.to)).toLowerCase() }),
  updated: () => tr("Job details edited"),
  timer_started: (d) => tr("Started {kind} timer on operation {operation}", { kind: trStatus(String(d.kind)).toLowerCase(), operation: str(d.operation) }),
  timer_stopped: (d) => {
    const v = { operation: str(d.operation), good: str(d.good ?? 0), scrap: str(d.scrap), reason: str(d.reason) };
    if (!d.scrap) return tr("Stopped timer on operation {operation}: {good} good", v);
    return d.reason ? tr("Stopped timer on operation {operation}: {good} good, {scrap} scrap ({reason})", v) : tr("Stopped timer on operation {operation}: {good} good, {scrap} scrap", v);
  },
  operation_done: (d) => {
    const v = { operation: str(d.operation), good: str(d.good), scrap: str(d.scrap) };
    const main = d.scrap ? tr("Operation {operation} complete: {good} good, {scrap} scrap", v) : tr("Operation {operation} complete: {good} good", v);
    return d.next ? `${main} · ${tr("operation {next} is ready", { next: str(d.next) })}` : main;
  },
  operation_auto_done: (d) => tr("Operation {operation} finished by itself at the planned time: {good} good", { operation: str(d.operation), good: str(d.good) }),
  timer_auto_stopped: (d) => tr("Timer on operation {operation} stopped at the planned time", { operation: str(d.operation) }),
  parts_counted: (d) => tr("Counted at operation {operation}: {good} good, {scrap} scrap", { operation: str(d.operation), good: str(d.good ?? 0), scrap: str(d.scrap ?? 0) }),
  count_corrected: (d) => tr("Count corrected at operation {operation}: {before} good before, now {good} good, {scrap} scrap", { operation: str(d.operation), before: str((d.from as { good?: number } | undefined)?.good ?? 0), good: str(d.good), scrap: str(d.scrap) }),
  rework: (d) => tr("{quantity} sent to rework at operation {operation} ({reason})", { quantity: str(d.quantity), operation: str(d.operation), reason: str(d.reason) }),
  material_picked: (d) => tr("Picked {quantity} of {material}", { quantity: str(d.quantity), material: str(d.material) }),
  material_returned: (d) => tr("Returned {quantity} of {material}", { quantity: str(d.quantity), material: str(d.material) }),
  file_added: (d) => tr("Added file {file}", { file: str(d.file) }),
  file_removed: (d) => tr("Removed file {file}", { file: str(d.file) }),
  inspection_failed: (d) => trn(Number(d.count), "Piece {piece}: {n} reading out of tolerance", "Piece {piece}: {n} readings out of tolerance", { piece: str(d.piece), n: str(d.count) }),
  remnant_saved: (d) => tr("Saved remnant {lot}: {quantity} of {material} ({dimensions})", { lot: str(d.lot), quantity: str(d.quantity), material: str(d.material), dimensions: str(d.dimensions) }),
  nested: (d) => tr("{quantity} parts planned in nest {nest} ({sheet} of {material})", { quantity: str(d.quantity), nest: str(d.nest), sheet: str(d.sheet), material: str(d.material) }),
  unnested: (d) => tr("Nest {nest} cancelled: parts back to nest", { nest: str(d.nest) }),
  nest_cut: (d) => tr("Nest {nest} cut: {quantity} parts good at operation {operation}, {hours} h", { nest: str(d.nest), quantity: str(d.quantity), operation: str(d.operation), hours: str(d.hours) }),
  inspection_plan_copied: (d) => tr("Inspection plan copied from the part ({balloons} balloons)", { balloons: str(d.balloons) }),
};
/** A log value as text, the way a template string would show it. */
function str(x: unknown) {
  return String(x);
}

type Tab = "files" | "log" | "scrap" | "cost" | "quality" | "certs";

/** Which statuses a job can move to from each status (the server enforces the same rules). */
const NEXT: Record<string, string[]> = {
  planned: ["released", "cancelled"],
  released: ["planned", "in_progress", "cancelled"],
  in_progress: ["complete"],
  complete: ["in_progress", "closed"],
  closed: [],
  cancelled: [],
};
const STATUS_TONE: Record<string, "ok" | "live" | "accent" | "bad" | undefined> = { released: "accent", in_progress: "ok", complete: "ok", cancelled: "bad" };
const TYPE_LABEL: Record<string, string> = { manufactured: "Made in house", purchased: "Bought in", material: "Material", service: "Service" };

/** The date each stage was last reached, from the job's history. */
function stageDates(j: JobDetail) {
  const out: Record<string, string> = {};
  // The log is newest first, so the first entry per status is the latest time it was reached.
  for (const e of j.log) if (e.action === "status" && typeof e.data.to === "string") out[e.data.to] ??= date(e.createdAt);
  out.planned ??= date(j.createdAt);
  return out;
}

export function JobDetailPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const job = useQuery({ queryKey: ["job", id], queryFn: () => api<JobDetail>(`/jobs/${id}`), refetchInterval: (q) => (["released", "in_progress"].includes(q.state.data?.status ?? "") ? 10_000 : false) });
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/auth/me"), staleTime: Infinity });
  const [tab, setTab] = useState<Tab>("files");
  const [fileCount, setFileCount] = useState<number | undefined>();
  const [form, setForm] = useState({ dueDate: "", priority: "50", notes: "" });
  const [dirty, setDirty] = useState(false);
  useUnsaved(dirty);
  useEffect(() => {
    if (!job.data || dirty) return;
    setForm({ dueDate: job.data.dueDate ?? "", priority: String(job.data.priority), notes: job.data.notes ?? "" });
  }, [job.data, dirty]);
  const done = (j: JobDetail) => (qc.setQueryData(["job", id], j), qc.invalidateQueries({ queryKey: ["jobs"] }), qc.invalidateQueries({ queryKey: ["dashboard"] }));
  const move = useMutation({ mutationFn: (status: string) => api<JobDetail>(`/jobs/${id}/status`, "POST", { status }), onSuccess: done });
  const save = useMutation({
    mutationFn: () => api<JobDetail>(`/jobs/${id}`, "PATCH", { dueDate: form.dueDate || null, priority: Number(form.priority), notes: form.notes || null }),
    onSuccess: (j) => (done(j), setDirty(false)),
  });
  if (job.error) return <ErrorNote error={job.error} />;
  if (!job.data) return <Loading />;
  const j = job.data;
  const late = OPEN.includes(j.status) && isPast(j.dueDate);
  const c = j.costs;
  const totalEst = c.laborEstimate + c.materialEstimate;
  const totalAct = c.laborActual + c.materialActual;
  const started = totalAct > 0;
  const finished = j.status === "complete" || j.status === "closed";
  const workOp = j.operations.find((o) => o.status === "running") ?? j.operations.find((o) => o.status === "ready");
  const allOpsDone = j.operations.length > 0 && j.operations.every((o) => o.status === "done");
  const editable = !["closed", "cancelled"].includes(j.status);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => (setForm({ ...form, [k]: e.target.value }), setDirty(true));
  const scrapTotal = j.operations.reduce((a, o) => a + o.quantityScrap, 0);
  const marginEst = j.revenue != null ? j.revenue - totalEst : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-1.5 text-[28px] font-semibold leading-tight tracking-tight">
            <Link to="/jobs" className="text-accent hover:underline">{tr("Jobs")}</Link>
            <ChevronRight className="h-6 w-6 text-muted" aria-hidden />
            <span className="num">{j.number}</span>
            {late && <Status value="late" />}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {j.parent && (
              <>
                <Link className="mr-1 inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent hover:underline" to={`/jobs/${j.parent.id}`}>
                  <Boxes className="h-3 w-3" /> {tr("Piece of {number}", { number: j.parent.number })}
                </Link>{" "}
              </>
            )}
            {j.salesOrderId
              ? trJsx("{job} for {order}", {
                  job: j.description,
                  order: (
                    <>
                      <Link className="text-accent hover:underline" to={`/sales-orders/${j.salesOrderId}`}>{j.salesOrderNumber}</Link>
                      {j.customerPo && <> {tr("(PO {po})", { po: j.customerPo })}</>}
                    </>
                  ),
                })
              : j.description}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {["released", "in_progress"].includes(j.status) && workOp && (
            <ButtonLink to={`/floor/op/${workOp.id}`} variant="primary">
              <HardHat className="h-4 w-4" /> {tr("Work on it")}
            </ButtonLink>
          )}
          {j.status === "planned" && <Button variant="primary" onClick={() => move.mutate("released")} disabled={move.isPending}>{tr("Release to shop")}</Button>}
          {j.status === "in_progress" && allOpsDone && <Button variant="primary" onClick={() => move.mutate("complete")} disabled={move.isPending}>{tr("Mark complete")}</Button>}
          {j.status === "complete" && <Button variant="primary" onClick={() => move.mutate("closed")} disabled={move.isPending}>{tr("Close job")}</Button>}
          <MoreMenu
            items={[
              ...(j.status === "released" ? [{ label: tr("Back to planned"), onClick: () => move.mutate("planned") }] : []),
              ...(j.status === "complete" ? [{ label: tr("Reopen"), onClick: () => move.mutate("in_progress") }] : []),
              ...(j.status === "planned" || j.status === "released" ? [{ label: tr("Cancel job"), onClick: () => move.mutate("cancelled"), danger: true }] : []),
            ]}
          />
        </div>
      </div>
      <ErrorNote error={move.error} />

      <div className="mb-5 px-1">
        {j.status === "cancelled" ? (
          <div className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{tr("This job was cancelled.")}</div>
        ) : (
          <StageTimeline stages={STAGES.map((x) => ({ ...x, label: tr(x.label) }))} current={j.status} dates={stageDates(j)} />
        )}
      </div>
      {["planned", "released", "in_progress"].includes(j.status) && <MaterialCheck j={j} />}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        <VarianceCard label={tr("Material cost")} partial={!finished} actual={started ? c.materialActual : null} estimate={c.materialEstimate} />
        <VarianceCard label={tr("Labor cost")} partial={!finished} actual={started ? c.laborActual : null} estimate={c.laborEstimate} />
        <VarianceCard label={tr("Total cost")} partial={!finished} actual={started ? totalAct : null} estimate={totalEst} />
        {finished ? (
          <VarianceCard label={tr("Margin")} actual={j.revenue != null ? j.revenue - totalAct : null} estimate={marginEst} moreIsBetter />
        ) : (
          <VarianceCard
            label={tr("Projected margin")}
            actual={marginEst}
            estimate={null}
            note={j.revenue ? tr("{pct}% · final when complete", { pct: num(((j.revenue - totalEst) / j.revenue) * 100, 1) }) : tr("Stock job")}
          />
        )}
        <VarianceCard label={tr("Revenue")} actual={j.revenue} estimate={null} note={`${num(j.quantity, 4)} × ${money(j.revenue != null ? j.revenue / j.quantity : null)}`} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col rounded-xl bg-panel p-4 shadow-panel ring-1 ring-line/70">
          <div className="text-[15px] font-medium">{j.customerName ?? tr("Stock job")}</div>
          <div className="num mt-1 text-[28px] font-semibold leading-tight">{j.number}</div>
          <div className="mt-3">
            <div className="text-[11px] text-muted">{tr("Part")}</div>
            {j.itemId ? (
              <Link to={`/items/${j.itemId}`} className="text-[17px] font-medium hover:text-accent hover:underline">{j.part?.name ?? j.description}</Link>
            ) : (
              <div className="text-[17px] font-medium">{j.description}</div>
            )}
          </div>
          {j.part?.packSpec && (
            <Link to={`/packaging/studio?item=${j.itemId}`} className="mt-3 block rounded-lg bg-panel-2 px-3 py-2 text-sm hover:ring-1 hover:ring-accent" title={tr("Open the packing study")}>
              <div className="text-[11px] text-muted">{tr("Packing")}</div>
              <div>
                {trJsx("{box}, {n} per pallet", {
                  box: <b>{tr("{n} per {container}", { n: num(j.part.packSpec.perBox, 0), container: j.part.packSpec.container.code })}</b>,
                  n: num(j.part.packSpec.boxesPerPallet, 0),
                })}
                <span className="text-muted"> · {trn(Math.ceil(j.quantity / j.part.packSpec.perBox), "{n} container for this job", "{n} containers for this job", { n: num(Math.ceil(j.quantity / j.part.packSpec.perBox), 0) })}</span>
              </div>
            </Link>
          )}
          <div className="mt-4 space-y-3">
            <InsetField label={tr("Status")} tone={STATUS_TONE[j.status]}>
              <select
                className={cx(insetControl, "text-[17px] font-medium", j.status === "in_progress" && "text-ok")}
                value={j.status}
                disabled={!NEXT[j.status]?.length || move.isPending}
                onChange={(e) => move.mutate(e.target.value)}
              >
                {[j.status, ...(NEXT[j.status] ?? [])].map((s) => (
                  <option key={s} value={s}>{label(s)}</option>
                ))}
              </select>
            </InsetField>
            <InsetField label={tr("Priority")}>
              <select className={insetControl} value={form.priority} onChange={set("priority")} disabled={!editable}>
                <option value="90">{tr("Urgent")}</option>
                <option value="70">{tr("High")}</option>
                <option value="50">{tr("Normal")}</option>
                <option value="30">{tr("Low")}</option>
                {!["90", "70", "50", "30"].includes(form.priority) && <option value={form.priority}>{tr("Custom ({priority})", { priority: form.priority })}</option>}
              </select>
            </InsetField>
            <div className="grid grid-cols-2 gap-3">
              <InsetField label={tr("Due")} tone={late ? "bad" : undefined}>
                <input type="date" className={cx(insetControl, late && "text-bad")} value={form.dueDate} onChange={set("dueDate")} disabled={!editable} />
              </InsetField>
              <InsetField label={tr("Quantity")}>
                <div className="num text-[15px]">
                  {num(j.quantity, 4)}
                  {j.quantityCompleted > 0 && <span className="text-xs text-muted"> · {tr("{n} done", { n: num(j.quantityCompleted, 4) })}</span>}
                </div>
              </InsetField>
            </div>
            <InsetField label={tr("Internal notes")}>
              <textarea rows={6} className={cx(insetControl, "resize-y text-sm leading-relaxed")} value={form.notes} onChange={set("notes")} disabled={!editable} placeholder={tr("Repeat order, approvals, special handling…")} />
            </InsetField>
          </div>
          <ErrorNote error={save.error} />
          <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-4">
            {dirty && (
              <>
                <Button onClick={() => setDirty(false)}>{tr("Discard")}</Button>
                <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>{tr("Save changes")}</Button>
              </>
            )}
            <Button
              onClick={() => printLabel({ jobNumber: j.number, part: j.part ? `${j.part.partNumber} rev ${j.part.revision}` : j.description, name: j.part?.name ?? j.description, customer: j.customerName, quantity: j.quantity, dueDate: j.dueDate })}
              title={tr("Print a label for the parts or bin")}
            >
              <Printer className="h-4 w-4" /> {tr("Label")}
            </Button>
            <Button onClick={() => printTraveler(j)} title={tr("Print the steps and material to follow the job through the shop")}>
              <Printer className="h-4 w-4" /> {tr("Traveler")}
            </Button>
          </div>
        </section>

        <section className="min-w-0 rounded-xl bg-panel shadow-panel ring-1 ring-line/70">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 className="text-xl font-semibold">{tr("Details")}</h2>
            <PillTabs<Tab>
              tabs={[
                { key: "files", label: tr("Attachments"), count: fileCount },
                { key: "log", label: tr("Log"), count: j.log.length },
                { key: "scrap", label: tr("Scrap"), count: scrapTotal || undefined },
                { key: "cost", label: tr("Cost") },
                { key: "quality", label: tr("Quality") },
                { key: "certs", label: tr("Report") },
              ]}
              value={tab}
              onChange={setTab}
            />
          </header>
          <div className="p-4">
            {tab === "files" && <FilesPanel entity="job" entityId={j.id} onCount={setFileCount} height={440} />}
            {tab === "cost" && (
              <Table head={[tr("Op"), tr("Work center"), R(tr("Est. hours")), R(tr("Actual hours")), R(tr("Est. cost")), R(tr("Actual cost")), R(tr("Difference"))]}>
                {j.operations.map((o) => {
                  const estH = o.setupHours + o.runHoursPerUnit * j.quantity;
                  const diff = o.actualCost - o.estimatedCost;
                  return (
                    <tr key={o.id}>
                      <Td className="text-muted">{o.sequence}</Td>
                      <Td>{o.workCenterCode ?? "—"}</Td>
                      <Td right>{num(estH, 2)}</Td>
                      <Td right>{o.actualHours ? num(o.actualHours, 2) : "—"}</Td>
                      <Td right>{money(o.estimatedCost)}</Td>
                      <Td right>{o.actualCost ? money(o.actualCost) : "—"}</Td>
                      <Td right className={o.actualCost ? (diff > 0 ? "text-bad" : "text-ok") : "text-muted"}>{o.actualCost ? `${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}` : "—"}</Td>
                    </tr>
                  );
                })}
              </Table>
            )}
            {tab === "scrap" && <ScrapView j={j} />}
            {tab === "quality" && <QualityTab jobId={j.id} itemId={j.itemId} />}
            {tab === "certs" && <ReportTab jobId={j.id} shop={me.data?.org.name ?? ""} customer={j.customerName} po={j.customerPo} />}
            {tab === "log" && (
              <ol className="space-y-3">
                {j.log.map((e) => (
                  <li key={e.id} className="flex gap-3 text-sm">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden />
                    <div>
                      {/* i18n-ignore: an action with no text yet shows its code */}
                      <div>{(LOG_TEXT[e.action] ?? (() => e.action.replace(/_/g, " ")))(e.data)}</div>
                      <div className="text-xs text-muted">
                        {new Date(e.createdAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}
                        {e.userName && ` · ${e.userName}`}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      </div>

      <PieceJobs j={j} />
      <BomRouting j={j} />
    </>
  );
}

function ScrapView({ j }: { j: JobDetail }) {
  const reasons = j.log.filter((e) => Number(e.data.scrap) > 0);
  const made = j.operations.reduce((a, o) => a + o.quantityGood + o.quantityScrap, 0);
  const scrap = j.operations.reduce((a, o) => a + o.quantityScrap, 0);
  if (!scrap) return <p className="py-10 text-center text-sm text-muted">{tr("No scrap reported on this job.")}</p>;
  return (
    <div className="space-y-5">
      <Table head={[tr("Op"), tr("Work center"), R(tr("Good")), R(tr("Scrap")), R(tr("Scrap rate"))]}>
        {j.operations.map((o) => (
          <tr key={o.id}>
            <Td className="text-muted">{o.sequence}</Td>
            <Td>{o.workCenterCode ?? "—"}</Td>
            <Td right>{num(o.quantityGood, 4)}</Td>
            <Td right className={o.quantityScrap ? "text-bad" : "text-muted"}>{num(o.quantityScrap, 4)}</Td>
            <Td right>{o.quantityGood + o.quantityScrap ? `${num((o.quantityScrap / (o.quantityGood + o.quantityScrap)) * 100, 1)}%` : "—"}</Td>
          </tr>
        ))}
      </Table>
      <div className="text-sm text-muted">
        {tr("{scrap} scrapped of {made} made across all operations.", { scrap: num(scrap, 4), made: num(made, 4) })}
      </div>
      {reasons.length > 0 && (
        <ol className="space-y-2">
          {reasons.map((e) => (
            <li key={e.id} className="text-sm">
              {trJsx(e.data.reason ? "{scrap} on operation {operation}: {reason}" : "{scrap} on operation {operation}", {
                scrap: <span className="font-medium text-bad">{tr("{n} scrap", { n: String(e.data.scrap) })}</span>,
                operation: String(e.data.operation),
                reason: String(e.data.reason),
              })}
              <span className="text-xs text-muted"> · {new Date(e.createdAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}{e.userName && ` · ${e.userName}`}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The jobs making this assembly's pieces: each with its own routing; assembly starts when all are done. */
function PieceJobs({ j }: { j: JobDetail }) {
  if (!j.children.length) return null;
  const done = j.children.filter((c) => ["complete", "closed"].includes(c.status)).length;
  const waiting = done < j.children.length;
  return (
    <section className="mt-5 min-w-0 overflow-hidden rounded-xl bg-panel shadow-panel ring-1 ring-line/70">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel-2/60 px-4 py-2.5">
        <h2 className="text-lg font-semibold">{tr("Pieces for this assembly")}</h2>
        <span className="text-sm text-muted">
          {tr("{done} of {total} finished", { done, total: j.children.length })}
        </span>
        <span className={cx("ml-auto rounded-md px-2 py-0.5 text-xs font-medium", waiting ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok")}>
          {waiting ? tr("Assembly waits until every piece is finished") : tr("All pieces ready: assembly can start")}
        </span>
      </header>
      <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
        {j.children.map((c) => {
          // Steps done, or parts made when that is further along (a one-step piece job counts part by part).
          const pct = Math.min(100, Math.round(Math.max(c.operationsTotal ? c.operationsDone / c.operationsTotal : 0, c.quantity > 0 ? c.quantityCompleted / c.quantity : 0) * 100));
          return (
            <Link key={c.id} to={`/jobs/${c.id}`} className="rounded-xl p-3 ring-1 ring-line transition hover:ring-2 hover:ring-accent">
              <div className="flex items-center justify-between gap-2">
                <span className="num font-semibold">{c.number}</span>
                <Status value={c.status} />
              </div>
              <div className="mt-0.5 line-clamp-2 text-sm text-muted">{c.description.replace(/ \(for [^)]+\)$/, "")}</div>
              <div className="mt-2 flex items-center gap-2 text-xs text-muted">
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-2">
                  <span className="block h-full bg-ok" style={{ width: `${pct}%` }} />
                </span>
                <span className="num">
                  {c.operationsTotal ? tr("{done}/{total} steps", { done: c.operationsDone, total: c.operationsTotal }) : tr("No routing yet")}
                </span>
              </div>
              <div className="num mt-1 text-xs text-muted">
                {tr("{done} of {total} made", { done: num(c.quantityCompleted, 4), total: num(c.quantity, 4) })}
                {c.pieces ? ` · ${tr("{n} sub-pieces", { n: c.pieces })}` : ""}
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/** The job's own copy of the part's bill of materials and routing, as a part card that expands. */
function BomRouting({ j }: { j: JobDetail }) {
  const [open, setOpen] = useState(true);
  const files = useQuery({ queryKey: ["files", "job", j.id], queryFn: () => api<FileRow[]>(`/files?entity=job&entityId=${j.id}`), refetchInterval: pollWhilePreparing });
  const model = (files.data ?? []).find((f) => f.kind === "cad" || f.kind === "mesh");
  const thumb = useThumb(model?.id);
  const est = j.costs.laborEstimate + j.costs.materialEstimate;
  // One-off quote lines become parts numbered after their quote (Q-1001-2), so they read as custom.
  const custom = !!j.part && /^Q-\d+-\d+$/.test(j.part.partNumber);
  const qc = useQueryClient();
  // A job keeps its own copy of the routing; this copies the part's current one (and makes piece jobs).
  const rebuild = useMutation({
    mutationFn: () => api<JobDetail>(`/jobs/${j.id}/rebuild`, "POST"),
    onSuccess: (d) => (qc.setQueryData(["job", j.id], d), qc.invalidateQueries({ queryKey: ["jobs"] })),
  });
  const canRebuild = !!j.itemId && ["planned", "released"].includes(j.status);
  return (
    <section className="mt-5 min-w-0 overflow-hidden rounded-xl bg-panel shadow-panel ring-1 ring-line/70">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel-2/60 px-4 py-2.5">
        <h2 className="text-lg font-semibold">{tr("Bill of materials & routing")}</h2>
        <span className="flex items-center gap-1.5 text-sm text-muted">
          <Lock className="h-3.5 w-3.5" aria-hidden /> {tr("Read-only view")}
        </span>
        <span className="hidden text-sm text-muted lg:inline">{tr("This is the job's own copy; changing the part does not change it.")}</span>
        <div className="ml-auto flex flex-wrap gap-1">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            <ChevronUp className="h-4 w-4" /> {tr("Collapse all")}
          </Button>
          <Button variant="ghost" onClick={() => setOpen(true)}>
            <ChevronDown className="h-4 w-4" /> {tr("Expand all")}
          </Button>
          {j.itemId && (
            <ButtonLink to={`/items/${j.itemId}`} variant="ghost">
              <Pencil className="h-4 w-4" /> {tr("Edit part routing")}
            </ButtonLink>
          )}
          {canRebuild && (
            <Button variant={j.operations.length ? "ghost" : "primary"} onClick={() => rebuild.mutate()} disabled={rebuild.isPending} title={tr("Replace this job's steps and materials with the part's current routing and bill of materials")}>
              <RefreshCw className="h-4 w-4" /> {tr("Copy routing from the part")}
            </Button>
          )}
        </div>
      </header>
      <div className="p-4">
        {rebuild.error && <ErrorNote error={rebuild.error} />}
        {canRebuild && !j.operations.length && (
          <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            {trJsx("This job was made before its part had a routing. Add the steps on the part (Edit part routing), then click {button}.", { button: <b>{tr("Copy routing from the part")}</b> })}
          </p>
        )}
        <div className="rounded-xl ring-1 ring-line">
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-4 p-3 text-left hover:bg-panel-2/50">
            <div className="flex h-24 w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-panel-2">
              {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : <Box className="h-8 w-8 text-muted" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="num truncate text-xl font-semibold">{j.part ? j.part.partNumber : j.description}</div>
              <div className="truncate text-muted">{j.part?.name ?? j.description}</div>
              {j.part && (
                <span className={cx("mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium", custom ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent")}>
                  {custom ? tr("Custom") : TYPE_LABEL[j.part.type] ? tr(TYPE_LABEL[j.part.type]!) : label(j.part.type)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                // i18n-ignore: "ea" is a unit code
                ["Quantity", `${num(j.quantity, 4)} ${j.part?.uom ?? "ea"}`],
                ["Unit cost", money(j.quantity ? est / j.quantity : null)],
                ["Total cost", money(est)],
              ].map(([k, v]) => (
                <div key={k} className="min-w-28 rounded-lg bg-panel-2 px-3 py-2 text-center">
                  <div className="text-xs text-muted">{tr(k!)}</div>
                  <div className="num mt-0.5 text-lg font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <ChevronDown className={cx("h-5 w-5 shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden />
          </button>
          {open && (
            <div className="space-y-5 border-t border-line p-3">
              <div className="min-w-0">
                <h3 className="mb-2 text-sm font-semibold">{tr("Routing")}</h3>
                <Table head={[tr("Op"), tr("Work center"), tr("Step"), R(tr("Hours")), R(tr("Good / scrap")), tr("Progress"), tr("Status"), ""]} empty={tr("This job has no operations.")}>
                  {j.operations.map((o) => {
                    const estH = o.setupHours + o.runHoursPerUnit * j.quantity;
                    const pct = o.status === "done" ? 100 : Math.min(99, Math.round((o.quantityGood / j.quantity) * 100));
                    return (
                      <tr key={o.id}>
                        <Td className="text-muted">{o.sequence}</Td>
                        <Td>
                          <div className="font-medium">{o.workCenterCode ?? "—"}</div>
                          <div className="text-xs text-muted">{o.workCenterName}</div>
                        </Td>
                        <Td className="min-w-48 whitespace-normal">{o.description ?? "—"}</Td>
                        <Td right>
                          {num(o.actualHours, 2)} <span className="text-muted">/ {num(estH, 2)}</span>
                        </Td>
                        <Td right>
                          {num(o.quantityGood, 4)}
                          {o.quantityScrap > 0 && <span className="text-bad"> / {num(o.quantityScrap, 4)}</span>}
                        </Td>
                        <Td>
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-panel-2">
                              <div className={cx("h-full", o.status === "running" ? "bg-live" : o.status === "done" ? "bg-ok" : "bg-accent")} style={{ width: `${pct}%` }} />
                            </div>
                            <span className="num text-xs text-muted">{pct}%</span>
                          </div>
                        </Td>
                        <Td><Status value={o.status} /></Td>
                        <Td>
                          {(o.status === "ready" || o.status === "running") && ["released", "in_progress"].includes(j.status) && (
                            <Link to={`/floor/op/${o.id}`} className="text-sm font-medium text-accent hover:underline">{trc("verb", "Open")}</Link>
                          )}
                        </Td>
                      </tr>
                    );
                  })}
                </Table>
              </div>
              <div className="min-w-0">
                <h3 className="mb-2 text-sm font-semibold">{tr("Materials and services")}</h3>
                <Table head={[tr("Item"), R(tr("Required")), R(tr("Picked")), R(tr("To pick")), R(tr("In stock")), R(tr("Cost"))]} empty={tr("No materials.")}>
                  {j.materials.map((m) => {
                    const left = Math.max(0, m.quantityRequired - m.quantityIssued);
                    return (
                      <tr key={m.id}>
                        <Td className="min-w-48 whitespace-normal">
                          {m.description}
                          {m.kind === "service" && <div className="text-xs text-muted">{tr("Outside service")}</div>}
                        </Td>
                        <Td right>{num(m.quantityRequired, 4)}</Td>
                        <Td right>{num(m.quantityIssued, 4)}</Td>
                        <Td right className={left > 0 && m.kind === "material" && j.status !== "planned" ? "text-warn" : "text-muted"}>{num(left, 4)}</Td>
                        <Td right className={m.onHand != null && m.kind === "material" && m.onHand - m.reserved + 1e-9 < left ? "font-medium text-bad" : "text-muted"}>{m.onHand == null ? "—" : num(m.onHand, 4)}</Td>
                        <Td right>
                          {money(m.quantityIssued * m.unitCost)} <span className="text-muted">/ {money(m.estimatedCost)}</span>
                        </Td>
                      </tr>
                    );
                  })}
                </Table>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Is there enough material in stock to make this job? Lists what is short, what is on order,
 * and links to buying and receiving it. Work cannot start before the material is picked, and
 * it can only be picked from stock.
 */
function MaterialCheck({ j }: { j: JobDetail }) {
  const mats = j.materials.filter((m) => m.kind === "material");
  if (!mats.length) return null;
  const rows = mats.map((m) => {
    const toPick = Math.max(0, Math.round((m.quantityRequired - m.quantityIssued) * 10000) / 10000);
    // Pieces made in house by this job's own piece jobs come into stock when those finish.
    const piece = m.itemId ? j.children.find((c) => c.itemId === m.itemId && c.status !== "cancelled") : undefined;
    // Stock kept for jobs released earlier is not free for this one.
    const free = m.onHand == null ? 0 : Math.max(0, m.onHand - m.reserved);
    const short = m.onHand == null ? 0 : Math.max(0, Math.round((toPick - free) * 10000) / 10000);
    return { m, toPick, short, piece };
  });
  const short = rows.filter((r) => r.short > 0 && !r.piece);
  const waiting = rows.filter((r) => r.short > 0 && r.piece);
  const toPick = rows.filter((r) => r.toPick > 0);
  const pieces = waiting.length > 0 && (
    <div className="mt-2 text-sm">
      <span className="font-medium">{tr("Made by the piece jobs, in stock when they finish:")}</span>{" "}
      {waiting.map(({ m, piece }, k) => (
        <span key={m.id}>
          {k > 0 && ", "}
          <Link className="text-accent hover:underline" to={`/jobs/${piece!.id}`}>{piece!.number}</Link> <span className="text-muted">({label(piece!.status)})</span>
        </span>
      ))}
    </div>
  );
  if (!short.length) {
    return (
      <div className="mb-4 rounded-xl bg-ok-soft px-4 py-3 text-sm ring-1 ring-ok/30">
        <div className="flex flex-wrap items-center gap-2">
          <Boxes className="h-4 w-4 text-ok" />
          <span>{waiting.length ? tr("No material to buy for this job.") : toPick.length ? tr("All material for this job is in stock. Pick it on the shop floor to start the first step.") : tr("All material for this job is picked.")}</span>
        </div>
        {pieces}
      </div>
    );
  }
  return (
    <div className="mb-4 rounded-xl bg-bad-soft px-4 py-3 text-sm ring-1 ring-bad/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-bad">{trn(short.length, "Not enough material: {n} item is short", "Not enough material: {n} items are short")}</span>
        <span className="flex gap-2">
          <ButtonLink to="/purchasing">{tr("Buying plan")}</ButtonLink>
          <ButtonLink to="/inventory">{tr("Receive stock")}</ButtonLink>
        </span>
      </div>
      <p className="mt-1 text-muted">{tr("The job cannot start until its material is picked, and material can only be picked from stock. Buy it or receive it first.")}</p>
      <ul className="mt-2 space-y-1">
        {short.map(({ m, toPick: need, short: s }) => (
          <li key={m.id} className="num">
            <span className="font-medium">{m.description}</span>
            {" · "}
            {tr("needed {need}, in stock {stock}, short {short} {unit}", { need: num(need, 4), stock: num(m.onHand ?? 0, 4), short: num(s, 4), unit: m.uom ?? "" })}
            {m.reserved > 0 && (m.onHand ?? 0) > 0 ? <span className="text-muted"> · {tr("{n} of the stock is kept for {jobs}, released earlier", { n: num(Math.min(m.reserved, m.onHand ?? 0), 4), jobs: m.reservedFor ?? "" })}</span> : null}
            {m.onOrder ? <span className="text-muted"> · {tr("{n} on order", { n: num(m.onOrder, 4) })}</span> : null}
          </li>
        ))}
      </ul>
      {pieces}
    </div>
  );
}
