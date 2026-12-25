import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, HardHat, Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { PinnedReports } from "./Reports.tsx";
import { api, type Dashboard, type JobSummary, type QuoteSummary, type SalesOrderSummary } from "../api.ts";
import { Badge, ButtonLink, cx, ErrorNote, Loading, MetricCard, PillTabs, Status, TabPanel } from "../components/ui.tsx";
import { date, isPast, money, num } from "../format.ts";
import { locale, tr, trn } from "../i18n/index.ts";

type BoardCol = { id: string; code: string; name: string; capacityHoursPerDay: number; backlogHours: number; finishDate: string | null; cards: { state: string; late: boolean }[] };
type Board = { columns: BoardCol[]; latePct: number };

const daysUntil = (iso: string | null) => (iso ? Math.round((new Date(`${iso.slice(0, 10)}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000) : null);

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? tr("Good morning") : h < 18 ? tr("Good afternoon") : tr("Good evening");
}

/** First steps for a shop with no quote yet: each done step is ticked from the real data. */
function GettingStarted() {
  const wcs = useQuery({ queryKey: ["work-centers"], queryFn: () => api<unknown[]>("/work-centers") });
  const items = useQuery({ queryKey: ["items", "", ""], queryFn: () => api<{ type: string }[]>("/items") });
  const customers = useQuery({ queryKey: ["customers", "", ""], queryFn: () => api<unknown[]>("/customers") });
  if (!wcs.data || !items.data || !customers.data) return null;
  const steps = [
    { done: wcs.data.length > 0, to: "/work-centers?new=1", title: tr("Add your machines"), text: tr("Each work center with its hourly rate: laser, press brake, welding…") },
    { done: items.data.some((i) => i.type === "material"), to: "/items/new?type=material", title: tr("Add your materials"), text: tr("Sheets, bars, tubes, with their unit and cost.") },
    { done: items.data.some((i) => i.type === "manufactured"), to: "/items/new", title: tr("Add a part you make"), text: tr("Its drawing, steps and material. A DXF makes it ready for nesting.") },
    { done: customers.data.length > 0, to: "/customers?new=1", title: tr("Add a customer"), text: tr("Who you quote and deliver to.") },
    { done: false, to: "/quotes/new", title: tr("Make your first quote"), text: tr("Mark it won and the order and its jobs are created.") },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <section className="mb-5 rounded-xl bg-panel p-4 shadow-panel ring-1 ring-line/70">
      <h2 className="text-xl font-semibold">{tr("Start here")}</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {steps.map((s, i) => (
          <li key={s.to}>
            <Link to={s.to} className={cx("block h-full rounded-lg p-3 text-sm ring-1 hover:ring-accent", i === next ? "bg-accent-soft ring-accent" : "ring-line")}>
              <div className="flex items-center gap-2 font-medium">{s.done ? <CheckCircle2 className="h-4 w-4 text-ok" aria-label={tr("Done")} /> : <span className="num text-muted">{i + 1}.</span>} {s.title}</div>
              <p className="mt-1 text-xs text-muted">{s.text}</p>
            </Link>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-sm text-muted">{tr("Only want to cut?")} <Link to="/nesting/quick" className="font-medium text-accent hover:underline">{tr("Nest DXF files")}</Link></p>
    </section>
  );
}

export function DashboardPage() {
  const d = useQuery({ queryKey: ["dashboard"], queryFn: () => api<Dashboard>("/dashboard") });
  const jobs = useQuery({ queryKey: ["jobs", "open", ""], queryFn: () => api<JobSummary[]>("/jobs?status=open") });
  const quotes = useQuery({ queryKey: ["quotes", "", ""], queryFn: () => api<QuoteSummary[]>("/quotes") });
  const orders = useQuery({ queryKey: ["sales-orders", "open", ""], queryFn: () => api<SalesOrderSummary[]>("/sales-orders?status=open") });
  const board = useQuery({ queryKey: ["board"], queryFn: () => api<Board>("/floor/board"), refetchInterval: 60_000 });
  const [prodTab, setProdTab] = useState<"due" | "late" | "running">("due");
  const [salesTab, setSalesTab] = useState<"sent" | "draft" | "orders">("sent");
  const nav = useNavigate();

  if (d.error) return <ErrorNote error={d.error} />;
  if (!d.data) return <Loading />;
  const s = d.data;
  const open = jobs.data ?? [];
  const late = open.filter((j) => isPast(j.dueDate));
  const running = open.filter((j) => j.status === "in_progress");
  const sent = (quotes.data ?? []).filter((q) => q.status === "sent");
  const drafts = (quotes.data ?? []).filter((q) => q.status === "draft");
  const expiring = sent.filter((q) => {
    const n = daysUntil(q.validUntil);
    return n != null && n <= 7;
  }).length;
  const prodRows = prodTab === "late" ? late : prodTab === "running" ? running : open;
  const cols = (board.data?.columns ?? []).filter((c) => c.cards.length || c.backlogHours);
  const maxDays = Math.max(5, ...cols.map((c) => (c.capacityHoursPerDay ? c.backlogHours / c.capacityHoursPerDay : 0)));

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">{greeting()}</h1>
          <p className="mt-1 text-sm text-muted">
            {new Date().toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })} ·{" "}
            {s.lateJobs ? <span className="font-medium text-bad">{trn(s.lateJobs, "{n} late job needs attention", "{n} late jobs need attention")}</span> : tr("Everything is on time")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to="/floor"><HardHat className="h-4 w-4" /> {tr("Shop floor")}</ButtonLink>
          <ButtonLink to="/quotes/new" variant="primary"><Plus className="h-4 w-4" /> {tr("New quote")}</ButtonLink>
        </div>
      </div>

      {quotes.data?.length === 0 && !open.length && <GettingStarted />}

      {/* The flow of work from quote to shipped, left to right. */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        <MetricCard to="/quotes" label={tr("Open quotes")} value={s.openQuotes} tone="accent" note={tr("{value} waiting on customers", { value: money(s.quotedValue, 0) })} badge={expiring ? <Badge tone="warn">{tr("{n} expiring", { n: expiring })}</Badge> : undefined} />
        <MetricCard to="/quotes" label={tr("Win rate")} value={s.winRate90 == null ? "—" : `${s.winRate90}%`} tone={s.winRate90 != null && s.winRate90 < 25 ? "warn" : "ok"} note={tr("Quotes decided in the last 90 days")} />
        <MetricCard to="/sales-orders" label={tr("Backlog")} value={money(s.backlog, 0)} tone="ok" note={trn(s.openOrders, "{n} open order", "{n} open orders")} />
        <MetricCard to="/jobs" label={tr("Open jobs")} value={s.openJobs} tone="line" note={tr("{n} running on the floor", { n: running.length })} />
        <MetricCard
          to="/jobs"
          label={tr("Late jobs")}
          value={s.lateJobs}
          tone={s.lateJobs ? "bad" : "ok"}
          badge={board.data ? <Badge tone={board.data.latePct ? "bad" : "ok"}>{tr("{pct}% of jobs", { pct: board.data.latePct })}</Badge> : undefined}
          note={s.lateJobs ? tr("Past their due date") : tr("Everything on time")}
        />
      </div>

      <section className="mt-5 rounded-xl bg-panel p-4 shadow-panel ring-1 ring-line/70">
        <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-semibold">{tr("Shop load")}</h2>
          <Link to="/floor/board" className="text-sm text-accent hover:underline">{tr("Open the schedule board")}</Link>
        </header>
        {!cols.length ? (
          <p className="py-6 text-center text-sm text-muted">{tr("No work queued at any work center.")}</p>
        ) : (
          <ul className="space-y-2.5">
            {cols.map((c) => {
              const days = c.capacityHoursPerDay ? c.backlogHours / c.capacityHoursPerDay : 0;
              const lateCards = c.cards.filter((x) => x.late).length;
              const isRunning = c.cards.some((x) => x.state === "running");
              return (
                <li key={c.id} className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)_auto] items-center gap-3 text-sm sm:grid-cols-[180px_minmax(0,1fr)_200px]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium">
                      <span className={cx("h-2 w-2 shrink-0 rounded-full", isRunning ? "bg-live" : "bg-line")} aria-label={isRunning ? tr("Running") : tr("Idle")} />
                      {c.code}
                    </div>
                    <div className="truncate text-xs text-muted">{c.name}</div>
                  </div>
                  <div className="h-3 overflow-hidden rounded-full bg-panel-2" title={tr("{days} days of work", { days: num(days, 1) })}>
                    <div className={cx("h-full rounded-full", lateCards ? "bg-bad" : days > 5 ? "bg-warn" : "bg-ok")} style={{ width: `${Math.max(2, (days / maxDays) * 100)}%` }} />
                  </div>
                  <div className="num text-right text-xs text-muted">
                    <span className="font-medium text-ink">{num(c.backlogHours, 1)} h</span> · {trn(c.cards.length, "{n} job", "{n} jobs")}
                    {lateCards > 0 && <span className="text-bad"> · {tr("{n} late", { n: lateCards })}</span>}
                    <div className="hidden sm:block">{c.finishDate ? tr("Clear by {date}", { date: date(c.finishDate) }) : ""}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="mt-5 grid gap-5 2xl:grid-cols-2">
        <TabPanel
          title={tr("Production")}
          tabs={
            <PillTabs
              tabs={[
                { key: "due" as const, label: tr("Due next"), count: open.length },
                { key: "late" as const, label: tr("Late"), count: late.length },
                { key: "running" as const, label: tr("Running"), count: running.length },
              ]}
              value={prodTab}
              onChange={setProdTab}
            />
          }
        >
          {!prodRows.length ? (
            <p className="py-8 text-center text-sm text-muted">{prodTab === "late" ? tr("No late jobs.") : prodTab === "running" ? tr("Nothing is running right now.") : tr("No open jobs.")}</p>
          ) : (
            <ul className="-my-1 divide-y divide-line">
              {prodRows.slice(0, 8).map((j) => {
                const pct = j.operationsTotal ? Math.round((j.operationsDone / j.operationsTotal) * 100) : 0;
                const lateJob = isPast(j.dueDate);
                const n = daysUntil(j.dueDate);
                return (
                  <li key={j.id}>
                    <button type="button" onClick={() => nav(`/jobs/${j.id}`)} className="flex w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-panel-2/60">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="num font-semibold">{j.number}</span>
                          <Status value={lateJob ? "late" : j.status} />
                        </div>
                        <div className="truncate text-sm text-muted">{j.customerName ?? tr("Stock")} · {j.description}</div>
                      </div>
                      <div className="hidden w-32 sm:block">
                        <div className="h-1.5 overflow-hidden rounded-full bg-panel-2">
                          <div className={cx("h-full", j.status === "in_progress" ? "bg-live" : "bg-accent")} style={{ width: `${pct}%` }} />
                        </div>
                        <div className="num mt-1 text-xs text-muted">{tr("{done}/{total} steps", { done: j.operationsDone, total: j.operationsTotal })}</div>
                      </div>
                      <div className={cx("num w-24 text-right text-sm", lateJob ? "font-medium text-bad" : "")}>
                        {date(j.dueDate)}
                        <div className="text-xs text-muted">{n == null ? "" : n < 0 ? tr("{n} d late", { n: -n }) : n === 0 ? tr("Today") : tr("in {n} d", { n })}</div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </TabPanel>

        <TabPanel
          title={tr("Sales")}
          tabs={
            <PillTabs
              tabs={[
                { key: "sent" as const, label: tr("With customer"), count: sent.length },
                { key: "draft" as const, label: tr("Drafts"), count: drafts.length },
                { key: "orders" as const, label: tr("Open orders"), count: orders.data?.length },
              ]}
              value={salesTab}
              onChange={setSalesTab}
            />
          }
        >
          {salesTab !== "orders" ? (
            (salesTab === "sent" ? sent : drafts).length ? (
              <ul className="-my-1 divide-y divide-line">
                {(salesTab === "sent" ? sent : drafts).slice(0, 8).map((q) => {
                  const n = daysUntil(q.validUntil);
                  const margin = q.totalPrice > 0 ? ((q.totalPrice - q.totalCost) / q.totalPrice) * 100 : 0;
                  return (
                    <li key={q.id}>
                      <button type="button" onClick={() => nav(`/quotes/${q.id}`)} className="flex w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-panel-2/60">
                        <div className="min-w-0 flex-1">
                          <div className="num font-semibold">{q.number}</div>
                          <div className="truncate text-sm text-muted">{q.customerName}</div>
                        </div>
                        <Badge tone={margin < 15 ? "bad" : "muted"}>{tr("{pct}% margin", { pct: num(margin, 1) })}</Badge>
                        {salesTab === "sent" && n != null && <Badge tone={n < 0 ? "bad" : n <= 7 ? "warn" : "muted"}>{n < 0 ? tr("Expired") : tr("{n} d left", { n })}</Badge>}
                        <div className="num w-28 text-right font-medium">{money(q.totalPrice)}</div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="py-8 text-center text-sm text-muted">{salesTab === "sent" ? tr("No quotes are out with customers.") : tr("No draft quotes.")}</p>
            )
          ) : (orders.data ?? []).length ? (
            <ul className="-my-1 divide-y divide-line">
              {(orders.data ?? []).slice(0, 8).map((o) => (
                <li key={o.id}>
                  <button type="button" onClick={() => nav(`/sales-orders/${o.id}`)} className="flex w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-panel-2/60">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="num font-semibold">{o.number}</span>
                        <Status value={o.status} />
                      </div>
                      <div className="truncate text-sm text-muted">{o.customerName}{o.customerPo && ` · ${tr("PO {po}", { po: o.customerPo })}`}</div>
                    </div>
                    <div className={cx("num text-sm", isPast(o.dueDate) ? "font-medium text-bad" : "text-muted")}>{tr("Due {date}", { date: date(o.dueDate) })}</div>
                    <div className="num w-28 text-right font-medium">{money(o.totalPrice)}</div>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-8 text-center text-sm text-muted">{tr("No open orders.")}</p>
          )}
        </TabPanel>
      </div>
      <div className="mt-5">
        <PinnedReports />
      </div>
    </>
  );
}
