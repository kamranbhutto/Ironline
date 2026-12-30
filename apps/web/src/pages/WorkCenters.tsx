import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { api, ApiError, type WorkCenter } from "../api.ts";
import { Badge, Button, cx, ErrorNote, Field, Input, Loading, MetricCard, Modal, PageHeader, Select, Status } from "../components/ui.tsx";
import { date, money, num } from "../format.ts";
import { tr, trn } from "../i18n/index.ts";

const KIND: Record<string, string> = { machine: "Machine", labor: "Labor / bench", outside: "Outside process" };

type Form = { code: string; name: string; kind: string; hourlyRate: string; capacityHoursPerDay: string; atPlannedTime: string; countByClock: boolean; active: boolean };
const blank: Form = { code: "", name: "", kind: "machine", hourlyRate: "", capacityHoursPerDay: "8", atPlannedTime: "continue", countByClock: false, active: true };
const AT_PLANNED: Record<string, string> = { continue: "Keeps running", stop: "Timer stops", complete: "Step finishes" };

const formOf = (w: WorkCenter): Form => ({ code: w.code, name: w.name, kind: w.kind, hourlyRate: String(w.hourlyRate), capacityHoursPerDay: String(w.capacityHoursPerDay), atPlannedTime: w.atPlannedTime ?? "continue", countByClock: w.countByClock ?? false, active: w.active });

export function WorkCentersPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["work-centers"], queryFn: () => api<WorkCenter[]>("/work-centers") });
  const [edit, setEdit] = useState<{ id?: string; form: Form } | null>(null);
  const [deleting, setDeleting] = useState<Pick<WorkCenter, "id" | "code" | "name"> | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => api(`/work-centers/${id}`, "DELETE"),
    onSuccess: () => {
      for (const k of ["work-centers", "board", "floor-wcs"]) qc.invalidateQueries({ queryKey: [k] });
      setDeleting(null);
    },
  });
  const askDelete = (w: Pick<WorkCenter, "id" | "code" | "name">) => (del.reset(), setEdit(null), setDeleting(w));
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("new") === "1") (setEdit({ form: blank }), setParams({}, { replace: true }));
  }, [params, setParams]);
  // Opened from the search box.
  const wanted = params.get("open");
  useEffect(() => {
    if (!wanted || !list.data) return;
    const w = list.data.find((x) => x.id === wanted);
    if (w) setEdit({ id: w.id, form: formOf(w) });
    setParams({}, { replace: true });
  }, [wanted, list.data, setParams]);
  const save = useMutation({
    mutationFn: () => {
      const f = edit!.form;
      const body = { ...f, hourlyRate: Number(f.hourlyRate || 0), capacityHoursPerDay: Number(f.capacityHoursPerDay || 0) };
      return edit!.id ? api(`/work-centers/${edit!.id}`, "PATCH", body) : api("/work-centers", "POST", body);
    },
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["work-centers"] }), setEdit(null)),
  });
  const board = useQuery({ queryKey: ["board"], queryFn: () => api<{ columns: { id: string; backlogHours: number; finishDate: string | null; cards: { state: string; late: boolean }[] }[] }>("/floor/board") });
  const all = list.data ?? [];
  const loads = all.map((w) => {
    const col = board.data?.columns.find((c) => c.id === w.id);
    return { code: w.code, hours: col?.backlogHours ?? 0, days: w.capacityHoursPerDay ? (col?.backlogHours ?? 0) / w.capacityHoursPerDay : 0, running: !!col?.cards.some((c) => c.state === "running") };
  });
  const totalHours = loads.reduce((a, l) => a + l.hours, 0);
  const totalCap = all.filter((w) => w.active).reduce((a, w) => a + w.capacityHoursPerDay, 0);
  const runningNow = loads.filter((l) => l.running).length;
  const busiest = loads.filter((l) => l.hours > 0).sort((x, y) => y.days - x.days)[0];
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setEdit({ ...edit!, form: { ...edit!.form, [k]: e.target.value } });

  return (
    <>
      <PageHeader
        title={tr("Work centers")}
        sub={tr("Machines, benches and outside processes, with the hourly rate used for quoting and costing")}
        actions={
          <Button variant="primary" onClick={() => (save.reset(), setEdit({ form: blank }))}>
            <Plus className="h-4 w-4" /> {tr("Add work center")}
          </Button>
        }
      />
      {list.isLoading ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCard label={tr("Work centers")} value={all.filter((w) => w.active).length} tone="accent" note={tr("{n} inactive", { n: all.filter((w) => !w.active).length })} />
            <MetricCard label={tr("Running now")} value={runningNow} tone={runningNow ? "ok" : "line"} note={tr("With a timer going")} />
            <MetricCard label={tr("Queued work")} value={`${num(totalHours, 0)} h`} tone="line" note={tr("{hours} h of capacity a day", { hours: num(totalCap, 0) })} />
            <MetricCard label={tr("Busiest")} value={busiest ? busiest.code : "—"} tone={busiest && busiest.days > 5 ? "warn" : "ok"} note={busiest ? tr("{days} days of work queued", { days: num(busiest.days, 1) }) : tr("Nothing queued")} />
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {all.map((w) => {
              const col = board.data?.columns.find((c) => c.id === w.id);
              const hours = col?.backlogHours ?? 0;
              const days = w.capacityHoursPerDay ? hours / w.capacityHoursPerDay : 0;
              const running = col?.cards.some((c) => c.state === "running");
              const late = col?.cards.filter((c) => c.late).length ?? 0;
              return (
                <div key={w.id} className={cx("flex flex-col rounded-xl bg-panel shadow-panel ring-1 ring-line/70 transition hover:ring-2 hover:ring-accent", !w.active && "opacity-60")}>
                <button
                  type="button"
                  onClick={() => (save.reset(), setEdit({ id: w.id, form: formOf(w) }))}
                  className="flex flex-1 flex-col rounded-xl p-4 pb-2 text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="num text-xl font-semibold">{w.code}</div>
                      <div className="truncate text-sm text-muted">{w.name}</div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge tone={w.kind === "outside" ? "accent" : "muted"}>{KIND[w.kind] ? tr(KIND[w.kind]!) : w.kind}</Badge>
                      {w.atPlannedTime && w.atPlannedTime !== "continue" && <Badge tone="accent">{tr("At planned time: {action}", { action: AT_PLANNED[w.atPlannedTime] ? tr(AT_PLANNED[w.atPlannedTime]!) : w.atPlannedTime })}</Badge>}
                      {w.countByClock && <Badge tone="ok">{tr("Counts parts by the clock")}</Badge>}
                      {!w.active ? <Status value="inactive" /> : running ? <Status value="running" /> : null}
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-panel-2 px-3 py-2">
                      <div className="text-xs text-muted">{tr("Rate")}</div>
                      <div className="num font-semibold">{money(w.hourlyRate)}/h</div>
                    </div>
                    <div className="rounded-lg bg-panel-2 px-3 py-2">
                      <div className="text-xs text-muted">{tr("Capacity")}</div>
                      <div className="num font-semibold">{tr("{hours} h/day", { hours: num(w.capacityHoursPerDay) })}</div>
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="flex justify-between text-xs text-muted">
                      <span className="num">{tr("{hours} h queued", { hours: num(hours, 1) })} · {trn(col?.cards.length ?? 0, "{n} job", "{n} jobs")}</span>
                      {late > 0 && <span className="text-bad">{tr("{n} late", { n: late })}</span>}
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-panel-2">
                      <div className={cx("h-full rounded-full", late ? "bg-bad" : days > 5 ? "bg-warn" : "bg-ok")} style={{ width: `${Math.min(100, (days / 10) * 100)}%` }} />
                    </div>
                    <div className="num mt-1 text-xs text-muted">{hours ? (col?.finishDate ? tr("{days} days of work · clear by {date}", { days: num(days, 1), date: date(col.finishDate) }) : tr("{days} days of work", { days: num(days, 1) })) : tr("Idle")}</div>
                  </div>
                </button>
                <div className="flex justify-end px-3 pb-3">
                  <Button variant="ghost" className="text-bad" aria-label={tr("Delete {name}", { name: w.code })} onClick={() => askDelete(w)}><Trash2 className="h-4 w-4" /> {tr("Delete")}</Button>
                </div>
                </div>
              );
            })}
            {!all.length && <p className="text-sm text-muted">{tr("Add your machines and work areas to start quoting.")}</p>}
          </div>
        </>
      )}
      <Modal open={!!edit} title={edit?.id ? tr("Edit work center") : tr("Add work center")} onClose={() => setEdit(null)}>
        {edit && (
          <form onSubmit={(e) => (e.preventDefault(), save.mutate())} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tr("Code")} error={fields.code}>
                <Input value={edit.form.code} onChange={set("code")} required autoFocus placeholder="MILL1" /* i18n-ignore: example code */ />
              </Field>
              <Field label={tr("Type")}>
                <Select value={edit.form.kind} onChange={set("kind")}>
                  <option value="machine">{tr("Machine")}</option>
                  <option value="labor">{tr("Labor / bench")}</option>
                  <option value="outside">{tr("Outside process")}</option>
                </Select>
              </Field>
              <div className="sm:col-span-2">
                <Field label={tr("Name")} error={fields.name}>
                  <Input value={edit.form.name} onChange={set("name")} required placeholder={tr("5-axis mill")} />
                </Field>
              </div>
              <Field label={tr("Hourly rate")} hint={tr("Machine + operator burden")} error={fields.hourlyRate}>
                <Input type="number" step="any" min={0} value={edit.form.hourlyRate} onChange={set("hourlyRate")} required />
              </Field>
              <Field label={tr("Capacity hours per day")} error={fields.capacityHoursPerDay}>
                <Input type="number" step="any" min={0} value={edit.form.capacityHoursPerDay} onChange={set("capacityHoursPerDay")} />
              </Field>
              <div className="sm:col-span-2">
                <Field label={tr("When the planned time is reached")} hint={tr("Finish the step suits timed work such as molding, curing or a machine cycle; the parts are counted good and the next step becomes ready.")}>
                  <Select value={edit.form.atPlannedTime} onChange={set("atPlannedTime")}>
                    <option value="continue">{tr("Keep running (the operator stops it)")}</option>
                    <option value="stop">{tr("Stop the timer")}</option>
                    <option value="complete">{tr("Finish the step")}</option>
                  </Select>
                </Field>
              </div>
              <label className="flex items-start gap-2 text-sm sm:col-span-2">
                <input type="checkbox" className="mt-0.5" checked={edit.form.countByClock} onChange={(e) => setEdit({ ...edit, form: { ...edit.form, countByClock: e.target.checked } })} />
                <span>
                  {tr("Count parts automatically while the timer runs")}
                  <span className="block text-xs text-muted">{tr("One good part each time the planned run time per part passes (30 s per part = 1 part every 30 s). Pause the timer when work stops.")}</span>
                </span>
              </label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={edit.form.active} onChange={(e) => setEdit({ ...edit, form: { ...edit.form, active: e.target.checked } })} />
                {tr("Active (can be used on new quotes and jobs)")}
              </label>
            </div>
            {!Object.keys(fields).length && <ErrorNote error={save.error} />}
            <div className="flex justify-end gap-2">
              {edit.id && <Button variant="ghost" className="mr-auto text-bad" onClick={() => askDelete({ id: edit.id!, code: edit.form.code, name: edit.form.name })}><Trash2 className="h-4 w-4" /> {tr("Delete")}</Button>}
              <Button onClick={() => setEdit(null)}>{tr("Cancel")}</Button>
              <Button type="submit" variant="primary" disabled={save.isPending}>{tr("Save")}</Button>
            </div>
          </form>
        )}
      </Modal>
      {deleting && (
        <Modal open title={tr("Delete {name}?", { name: deleting.code })} onClose={() => setDeleting(null)}>
          {!del.error && <p className="text-sm">{tr("{name} is deleted for good. A work center used on a part, quote, job or nest cannot be deleted.", { name: deleting.name })}</p>}
          <ErrorNote error={del.error} />
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)} disabled={del.isPending}>{del.error ? tr("Close") : tr("Cancel")}</Button>
            {!del.error && <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate(deleting.id)}>{tr("Delete work center")}</Button>}
          </div>
        </Modal>
      )}
    </>
  );
}
