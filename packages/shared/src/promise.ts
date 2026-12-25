/**
 * Delivery promise: the earliest date an order can ship, from material and shop capacity.
 *
 * Material: a new order comes after every open job. Free stock = on hand − what open jobs still
 * need; open purchase orders add to it on their due dates; anything still missing has to be
 * bought and arrives after the main vendor's lead time.
 *
 * Capacity: each work center is busy with its current backlog (hours left on open jobs ÷ hours
 * per day). The new work queues after it, step after step, Monday to Friday. Pieces made in
 * house are scheduled before the assembly that uses them. One working day is added at the end
 * for final inspection and packing.
 *
 * Pure: the caller gathers the data. Dates are ISO yyyy-mm-dd.
 */
import { addDaysIso } from "./purchasing.ts";

const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** Working days kept at the end for final inspection and packing. */
export const SHIP_BUFFER_DAYS = 1;

// ── Working days ────────────────────────────────────────────────────────────

const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const isWorkday = (iso: string) => dow(iso) !== 0 && dow(iso) !== 6;

/** The date `days` working days after `from` (fractions round up to the next whole day). */
export function addWorkdays(from: string, days: number): string {
  let d = from;
  let left = Math.ceil(r4(days));
  while (left > 0) {
    d = addDaysIso(d, 1);
    if (isWorkday(d)) left--;
  }
  return d;
}

/** Working days from `from` until work can start on `to`; a weekend `to` counts to the Monday after. */
export function workdaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = from; d < to; ) {
    d = addDaysIso(d, 1);
    if (isWorkday(d)) n++;
  }
  if (to > from && !isWorkday(to)) n++;
  return n;
}

/** Calendar days from `from` to `to`. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// ── Material ────────────────────────────────────────────────────────────────

export interface MaterialSupply {
  /** On hand now. */
  onHand: number;
  /** What open jobs still have to pick (they come first). */
  committed: number;
  /** Open purchase order lines still to arrive. */
  incoming: { date: string | null; quantity: number; label: string; status?: string }[];
  /** Main vendor's lead time in days; null when no vendor is set. */
  leadDays: number | null;
  vendor: string | null;
  /** Smallest amount the vendor sells. */
  minOrder: number | null;
}

export interface MaterialPromise {
  need: number;
  free: number;
  /** Purchase orders this need waits for (the ones that make it enough). */
  fromOrders: { label: string; date: string; quantity: number; status?: string }[];
  /** Still to buy, and when an order placed today arrives. */
  toBuy: number;
  arrival: string | null;
  /** When all of `need` is there. */
  readyDate: string;
  source: "stock" | "order" | "buy" | "unknown";
}

export function promiseMaterial(today: string, need: number, s: MaterialSupply): MaterialPromise {
  need = r4(need);
  let have = r4(s.onHand - s.committed);
  const free = Math.max(0, have);
  if (have >= need) return { need, free, fromOrders: [], toBuy: 0, arrival: null, readyDate: today, source: "stock" };
  const fromOrders: MaterialPromise["fromOrders"] = [];
  const incoming = [...s.incoming].map((x) => ({ ...x, date: x.date && x.date > today ? x.date : today })).sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const x of incoming) {
    have = r4(have + x.quantity);
    fromOrders.push({ label: x.label, date: x.date, quantity: x.quantity, status: x.status });
    if (have >= need) return { need, free, fromOrders, toBuy: 0, arrival: null, readyDate: x.date, source: "order" };
  }
  let toBuy = r4(need - have);
  if (s.minOrder && s.minOrder > toBuy) toBuy = s.minOrder;
  if (s.leadDays == null) return { need, free, fromOrders, toBuy, arrival: null, readyDate: fromOrders.at(-1)?.date ?? today, source: "unknown" };
  const arrival = addDaysIso(today, s.leadDays);
  const last = fromOrders.at(-1)?.date ?? today;
  return { need, free, fromOrders, toBuy, arrival, readyDate: arrival > last ? arrival : last, source: "buy" };
}

// ── Capacity ────────────────────────────────────────────────────────────────

export interface PromiseOp {
  workCenterId: string | null;
  hours: number;
}

/** A job to plan: its own steps, the materials it needs, and the pieces made for it first. */
export interface PromiseJob {
  key: string;
  ops: PromiseOp[];
  /** Material ready date for this job (latest of its materials). */
  materialReady: string;
  pieces: PromiseJob[];
}

export interface WorkCenterState {
  /** Hours a day; 0 or less means it is not planned by capacity (outside work). */
  capacity: number;
  /** Hours already waiting there. */
  backlogHours: number;
}

export interface ScheduledOp {
  jobKey: string;
  workCenterId: string | null;
  hours: number;
  start: string;
  end: string;
  /** Working days this step waits for the work center to be free. */
  waitDays: number;
}

/**
 * Plan jobs one after the other on the shop's work centers. `free` (working-day offsets from
 * today, per work center) is shared and updated, so several lines queue behind each other.
 */
export function scheduleJobs(today: string, jobs: PromiseJob[], centers: Map<string, WorkCenterState>, free = new Map<string, number>()) {
  for (const [id, w] of centers) if (!free.has(id)) free.set(id, w.capacity > 0 ? w.backlogHours / w.capacity : 0);
  const steps: ScheduledOp[] = [];
  const plan = (job: PromiseJob): number => {
    // Pieces first; the job's first step waits for them and for its material.
    let t = Math.max(0, workdaysBetween(today, job.materialReady), ...job.pieces.map(plan));
    for (const op of job.ops) {
      const w = op.workCenterId ? centers.get(op.workCenterId) : undefined;
      const cap = w && w.capacity > 0 ? w.capacity : 8;
      const queued = op.workCenterId && w && w.capacity > 0 ? free.get(op.workCenterId) ?? 0 : 0;
      const start = Math.max(t, queued);
      const end = start + op.hours / cap;
      if (op.workCenterId && w && w.capacity > 0) free.set(op.workCenterId, end);
      steps.push({ jobKey: job.key, workCenterId: op.workCenterId, hours: r4(op.hours), start: addWorkdays(today, start), end: addWorkdays(today, end), waitDays: r4(Math.max(0, queued - t)) });
      t = end;
    }
    return t;
  };
  const ends = jobs.map((j) => {
    const end = plan(j);
    return { key: j.key, end, shipDate: addWorkdays(today, Math.ceil(r4(end)) + SHIP_BUFFER_DAYS) };
  });
  return { steps, jobs: ends, free };
}
