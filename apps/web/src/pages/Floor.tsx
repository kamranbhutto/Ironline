import { useQuery } from "@tanstack/react-query";
import { Boxes, Hourglass, Package, Pause, Play, RefreshCw, Activity, Clock, CircleDashed } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../api.ts";
import { runTimeText } from "../components/RunTimeInput.tsx";
import { Button, ButtonLink, Card, cx, ErrorNote, Input, Loading, PageHeader, Status } from "../components/ui.tsx";
import { date, isPast, num } from "../format.ts";
import { locale, tr, trn } from "../i18n/index.ts";

// ── Types ───────────────────────────────────────────────────────────────────
type FloorWc = { id: string; code: string; name: string; kind: string; queued: number; running: number };
type QueueRow = {
  id: string; sequence: number; description: string | null; status: string; setupHours: number; runHoursPerUnit: number; quantityGood: number; partsHere?: number | null;
  jobId: string; jobNumber: string; jobDescription: string; quantity: number; dueDate: string | null; priority: number; customerName: string | null; partNumber: string | null;
};

// ── Work center picker + queue ──────────────────────────────────────────────
export function FloorPage() {
  const [params, setParams] = useSearchParams();
  const wcId = params.get("wc") ?? "";
  const nav = useNavigate();
  const wcs = useQuery({ queryKey: ["floor-wcs"], queryFn: () => api<FloorWc[]>("/floor/work-centers"), refetchInterval: 20_000 });
  const queue = useQuery({ queryKey: ["floor-queue", wcId], queryFn: () => api<QueueRow[]>(`/floor/work-centers/${wcId}/queue`), enabled: !!wcId, refetchInterval: 15_000 });
  const wc = wcs.data?.find((w) => w.id === wcId);
  return (
    <>
      <PageHeader
        title={tr("Shop floor")}
        sub={wc ? `${wc.code} · ${wc.name}` : tr("Pick your work center to see what to run next")}
        actions={
          <>
            <Link to="/floor/board" className="inline-flex min-h-9 items-center rounded-lg px-3.5 text-sm font-medium ring-1 ring-inset ring-line hover:bg-panel-2">{tr("Schedule board")}</Link>
            {wc && <Button onClick={() => setParams({})}>{tr("Change work center")}</Button>}
          </>
        }
      />
      {!wcId ? (
        wcs.isLoading ? <Loading /> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {(wcs.data ?? []).map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setParams({ wc: w.id })}
                className="rounded-xl bg-panel p-5 text-left shadow-panel ring-1 ring-line/70 transition hover:ring-2 hover:ring-accent"
              >
                <div className="text-lg font-semibold">{w.code}</div>
                <div className="text-sm text-muted">{w.name}</div>
                <div className="mt-4 flex items-center gap-3 text-sm">
                  <span className="num font-medium">{tr("{n} in queue", { n: w.queued })}</span>
                  {w.running > 0 && <Status value="running" />}
                </div>
              </button>
            ))}
            {!wcs.data?.length && <p className="text-sm text-muted">{tr("No work centers yet. Add them under Setup → Work centers.")}</p>}
          </div>
        )
      ) : queue.isLoading ? (
        <Loading />
      ) : (
        <div className="space-y-3">
          {!(queue.data ?? []).length && (
            <Card><p className="py-8 text-center text-sm text-muted">{tr("Nothing to run here. A job appears when the step before has counted its first good part.")}</p></Card>
          )}
          {(queue.data ?? []).map((o, i) => (
            <button
              key={o.id}
              type="button"
              onClick={() => nav(`/floor/op/${o.id}`)}
              className={cx("flex w-full flex-wrap items-center gap-4 rounded-xl bg-panel p-4 text-left shadow-panel ring-1 transition hover:ring-2 hover:ring-accent", o.status === "running" ? "ring-live" : "ring-line/70")}
            >
              <span className="num flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-sm font-semibold text-muted">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold">{o.jobNumber}</span>
                  <span className="text-sm text-muted">{tr("Op {seq}", { seq: o.sequence })}</span>
                  <Status value={o.status} />
                </div>
                <div className="truncate text-sm">{o.description || o.jobDescription}</div>
                <div className="text-xs text-muted">{[o.customerName, o.partNumber].filter(Boolean).join(" · ")}</div>
              </div>
              <div className="num text-right text-sm">
                <div>{tr("{done} / {total} pcs", { done: num(o.quantityGood, 4), total: num(o.quantity, 4) })}</div>
                {o.partsHere != null && <div className={cx("text-xs font-medium", o.partsHere > 0 ? "text-ok" : "text-warn")}>{o.partsHere > 0 ? trn(o.partsHere, "{n} part waiting here", "{n} parts waiting here", { n: num(o.partsHere, 4) }) : tr("Waiting for the next part")}</div>}
                <div className="text-xs text-muted">{tr("{n} h planned", { n: num(o.setupHours + o.runHoursPerUnit * o.quantity, 2) })}</div>
              </div>
              <div className={cx("num w-28 text-right text-sm", isPast(o.dueDate) ? "font-semibold text-bad" : "")}>{tr("Due {date}", { date: date(o.dueDate) })}</div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ── Schedule board ──────────────────────────────────────────────────────────
type BoardCard = QueueRow & { workCenterId: string; remainingHours: number; state: string; late: boolean; materialShort: boolean; jobStatus: string };
type BoardData = { columns: { id: string; code: string; name: string; capacityHoursPerDay: number; backlogHours: number; finishDate: string | null; cards: BoardCard[] }[]; latePct: number; updatedAt: string };

const STATE: Record<string, { label: string; cls: string; icon: typeof Play }> = {
  running: { label: "Running", cls: "bg-[#5cc735] text-white", icon: Activity },
  paused: { label: "Paused", cls: "bg-[#8d949c] text-white", icon: Pause },
  ready: { label: "Ready", cls: "bg-[#4fb6ef] text-white", icon: Play },
  setup_pending: { label: "Setup pending", cls: "bg-[#8b74e0] text-white", icon: Hourglass },
  waiting: { label: "Waiting on previous step", cls: "bg-panel-2 text-muted", icon: Clock },
  pieces: { label: "Waiting for pieces", cls: "bg-warn-soft text-warn", icon: Boxes },
  planned: { label: "Not released", cls: "bg-panel-2 text-muted", icon: CircleDashed },
};
const PRIORITY = (p: number) => (p >= 90 ? "Urgent" : p >= 70 ? "High" : p >= 40 ? "Moderate" : "Low");
const shortDate = (s: string | null) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString(locale(), { month: "numeric", day: "numeric", year: "2-digit" }) : "—");
const hm = (h: number) => {
  const m = Math.round(h * 60);
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

export function BoardPage() {
  const nav = useNavigate();
  const b = useQuery({ queryKey: ["board"], queryFn: () => api<BoardData>("/floor/board"), refetchInterval: 30_000 });
  const [q, setQ] = useState("");
  if (b.error) return <ErrorNote error={b.error} />;
  if (!b.data) return <Loading />;
  const match = (c: BoardCard) => !q || `${c.jobNumber} ${c.customerName ?? ""} ${c.partNumber ?? ""}`.toLowerCase().includes(q.toLowerCase());
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{tr("Schedule — all work centers")}</h1>
          <p className="text-xs text-muted">{tr("Last updated {when} · each column runs top to bottom", { when: new Date(b.data.updatedAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cx("num rounded-lg px-3 py-2 text-sm font-semibold", b.data.latePct ? "bg-bad text-white" : "bg-ok-soft text-ok")}>{tr("Late {pct}%", { pct: b.data.latePct })}</span>
          <Input type="search" placeholder={tr("Search job, customer, part")} aria-label={tr("Find on the board")} value={q} onChange={(e) => setQ(e.target.value)} className="w-64!" />
          <Button variant="primary" disabled={b.isFetching} onClick={() => b.refetch()}><RefreshCw className={cx("h-4 w-4", b.isFetching && "animate-spin")} /> {tr("Refresh")}</Button>
          <span className="num text-xs text-muted" title={tr("Last update")}>{new Date(b.dataUpdatedAt).toLocaleTimeString(locale())}</span>
        </div>
      </div>
      {b.data.columns.length === 0 && (
        <div className="rounded-xl bg-panel p-8 text-center text-sm text-muted ring-1 ring-line/70">
          <p className="mb-3">{tr("The board shows one column per work center. Add your machines first.")}</p>
          <ButtonLink to="/work-centers?new=1" variant="primary">{tr("Add work center")}</ButtonLink>
        </div>
      )}
      <div className="-mx-4 flex h-[calc(100vh-200px)] min-h-[420px] gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        {b.data.columns.map((col) => {
          const cards = col.cards.filter(match);
          const idle = col.cards.length === 0;
          return (
            <section key={col.id} className={cx("flex shrink-0 flex-col border-r border-line pr-3 last:border-r-0", idle ? "w-40" : "w-[250px]")}>
              <header className="mb-2 border-b-2 border-ink/80 pb-1.5 pt-1">
                <div className="truncate text-xl font-semibold" title={col.name}>{col.code} {!idle && <span className="text-sm font-normal text-muted">{col.name}</span>}</div>
                <div className="num text-xs text-muted">
                  {idle ? tr("Idle") : <>{tr("Backlog {n} hrs", { n: num(col.backlogHours, 0) })}{col.finishDate ? `, ${date(col.finishDate)}` : ""}</>}
                </div>
              </header>
              <div className="flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
                {cards.map((c) => {
                  const st = STATE[c.state] ?? STATE.ready!;
                  const Icon = st.icon;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => nav(c.jobStatus === "planned" ? `/jobs/${c.jobId}` : `/floor/op/${c.id}`)}
                      className={cx("rounded-lg bg-panel p-3 text-left shadow-panel ring-1 transition hover:ring-2 hover:ring-accent", c.late ? "ring-2 ring-bad" : "ring-line/70")}
                    >
                      <div className="text-[17px] font-semibold">{tr("Job {number}", { number: c.jobNumber })}</div>
                      <div className={cx("mt-1.5 flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium", st.cls)}>
                        <Icon className="h-4 w-4" aria-hidden /> {tr(st.label)}
                      </div>
                      {c.materialShort && c.jobStatus !== "planned" && (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-[#ece8fb] px-1.5 py-0.5 text-[11px] text-[#5b45b8]"><Package className="h-3 w-3" aria-hidden /> {tr("Material not picked")}</div>
                      )}
                      <div className="num mt-1.5 text-xs">{tr("{time} left", { time: hm(c.remainingHours) })}</div>
                      <div className="num text-[11px] text-muted" title={tr("Planned time: setup once, then run time for every piece")}>
                        {tr("{setup} h setup + {qty} × {run}", { setup: num(c.setupHours, 2), qty: num(c.quantity, 0), run: runTimeText(c.runHoursPerUnit) })}
                      </div>
                      <div className="text-[11px] text-muted">{tr("Priority: {level}", { level: tr(PRIORITY(c.priority)) })}</div>
                      <div className="num mt-1.5 flex justify-between gap-2 text-sm font-semibold">
                        <span className={cx("whitespace-nowrap", c.late && "text-bad")}>{tr("Due {date}", { date: shortDate(c.dueDate) })}</span>
                        <span className="truncate font-medium" title={c.description ?? undefined}>{c.description || tr("Op")} ({c.sequence / 10})</span>
                      </div>
                      <div className="mt-1 flex justify-between gap-2 text-xs font-medium">
                        <span className="truncate">{c.customerName ?? tr("Stock")}</span>
                        <span className="truncate text-muted">{c.partNumber}</span>
                      </div>
                    </button>
                  );
                })}
                {idle && <div className="px-1.5 text-xs text-muted">{tr("Nothing scheduled")}</div>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
