/**
 * Nesting: lay sheet-metal parts from several jobs out on sheets, see the sheets and yield, then
 * mark the nest as cut (which issues the sheets, keeps the off-cuts and counts the parts).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp, Layers, Plus, Printer, Scissors } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, qs } from "../api.ts";
import { date, isPast, money, num } from "../format.ts";
import { changedFlats, nestableUnit } from "@ironline/shared";
import { uploadFiles } from "../components/Files.tsx";
import { tr, trn } from "../i18n/index.ts";
import { downloadNestDxf, printCutSheet } from "../nestFiles.ts";
import { Badge, Button, ButtonLink, Card, cx, DetailTitle, ErrorNote, Input, Loading, MetricCard, Modal, MoreMenu, PageHeader, R, Select, Status, Table, Td, ViewTabs } from "../components/ui.tsx";

// ── Types ───────────────────────────────────────────────────────────────────

export type FlatPattern = { source: "dxf" | "rect"; fileName?: string | null; units: string; w: number; h: number; area: number; areaExact: boolean; cut: number; pierces: number; paths: string[]; skippedLayers?: string[]; outlines?: number; unitsKnown?: boolean };
type Placement = { key: string; x: number; y: number; w: number; h: number; rot: 0 | 90 };
type Sheet = { stockKey: string; lotId: string | null; remnant: boolean; l: number; w: number; placements: Placement[]; usedL: number; offcut: { l: number; w: number } | null; partArea: number; lotNumber?: string; remnantLot?: string };
type Group = { itemId: string; partNumber: string; description: string; uom: string; sheetL: number; sheetW: number; thickness: number | null; workCenterId: string; workCenterCode: string; workCenterName: string; jobs: number; parts: number; noFlat: number; firstDue: string | null };
type Candidate = { jobId: string; jobNumber: string; jobStatus: string; dueDate: string | null; jobQuantity: number; itemId: string | null; partNumber: string | null; description: string; flat: FlatPattern | null; opSequence: number; remaining: number; inNests: number };
type Candidates = { material: { id: string; partNumber: string; description: string; uom: string; unitCost: number; sheetL: number | null; sheetW: number | null; thickness: number | null; nestable: boolean }; workCenter: { id: string; code: string; name: string }; jobs: Candidate[] };
type PlanLine = { jobId: string; jobNumber: string; partNumber: string | null; description: string; quantity: number; flat: FlatPattern; sheetQty: number; needQty: number; hours: number; estimateQty: number; dueDate: string | null };
type Plan = {
  material: { partNumber: string; uom: string; sheetL: number; sheetW: number; thickness: number | null };
  layout: Sheet[];
  lines: PlanLine[];
  summary: { sheets: number; fromStock: number; remnants: number; toBuy: number; offcuts: { l: number; w: number }[]; yieldPct: number; material: number; materialCost: number; estimate: number; hours: number; cut: number; pierces: number; parts: number };
  lots: Record<string, string>;
};
type NestRow = { id: string; number: string; status: string; sheets: number; yieldPct: number; estimatedHours: number; createdAt: string; cutAt: string | null; partNumber: string; materialDescription: string; workCenterName: string; jobs: number; parts: number; toBuy: number };
type NestLine = { id: string; jobId: string; jobNumber: string; jobStatus: string; dueDate: string | null; jobQuantity: number; itemId: string | null; partNumber: string | null; description: string; flat: FlatPattern | null; quantity: number; sheetQty: number; requiredDelta: number; hours: number; opSequence: number; opStatus: string; opGood: number };
type NestDetail = {
  id: string; number: string; status: string; materialCost: number; gap: number; margin: number; keepOffcuts: boolean; sheets: number; yieldPct: number; estimatedHours: number; actualHours: number | null; notes: string | null; createdAt: string; cutAt: string | null; createdByName: string | null;
  material: { id: string; partNumber: string; description: string; uom: string; unitCost: number; sheetL: number | null; sheetW: number | null; thickness: number | null };
  workCenter: { id: string; code: string; name: string; hourlyRate: number };
  layout: Sheet[];
  lines: NestLine[];
  lots: Record<string, { id: string; lotNumber: string; quantity: number }>;
  log: { id: string; action: string; data: Record<string, unknown>; at: string; user: string | null }[];
};

/** One colour per job on the sheet drawings. */
export const HUES = ["#2f6fdf", "#d9822b", "#2e9e6a", "#9b51e0", "#d64545", "#1f9fb4", "#b8860b", "#c2410c", "#4f46e5", "#0f766e"];
const mm = (n: number) => `${num(n, 0)} mm`;
export const sheetSize = (l: number | null, w: number | null, t?: number | null) => (l && w ? `${num(l, 0)} × ${num(w, 0)}${t ? ` × ${num(t, 1)}` : ""} mm` : tr("No sheet size"));

// ── Flat pattern helpers ────────────────────────────────────────────────────

/** What to check on a flat pattern read from a DXF. */
export function FlatNotes({ flat }: { flat: FlatPattern }) {
  if (flat.source !== "dxf") return null;
  const notes = [
    flat.unitsKnown === false && tr("The file does not give its unit: read as mm. Check the size."),
    (flat.outlines ?? 1) > 1 && tr("{n} separate outlines in this file: nested together as one part", { n: flat.outlines }),
    !flat.areaExact && tr("The outline is not closed, so the area is the bounding box"),
  ].filter(Boolean) as string[];
  return (
    <>
      {notes.map((n) => <div key={n} className="mt-1 text-xs text-warn">{n}</div>)}
      {!!flat.skippedLayers?.length && <div className="mt-1 text-xs text-muted">{tr("Not cut (bends, notes): layer {layers}", { layers: flat.skippedLayers.join(", ") })}</div>}
    </>
  );
}

/** Choose a DXF from the computer: it is attached to the part and becomes its flat pattern. */
export function FlatUpload({ itemId, primary }: { itemId: string; primary?: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const up = useMutation({
    mutationFn: async (f: File) => {
      const [saved] = await uploadFiles("item", itemId, [f]);
      return api(`/items/${itemId}/flat`, "PUT", { source: "dxf", attachmentId: saved!.id, units: null });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["nest-candidates"] });
      qc.invalidateQueries({ queryKey: ["item", itemId] });
      qc.invalidateQueries({ queryKey: ["files", "item", itemId] });
    },
  });
  return (
    <span className="inline-block">
      <input ref={input} type="file" accept=".dxf" className="hidden" aria-label={tr("Upload DXF")} onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ""; }} />
      <Button variant={primary ? "primary" : "secondary"} disabled={up.isPending} onClick={() => input.current?.click()}><FileUp className="h-4 w-4" /> {up.isPending ? tr("Uploading…") : tr("Upload DXF")}</Button>
      {up.error && <span className="mt-1 block max-w-64 text-xs text-bad">{up.error.message}</span>}
    </span>
  );
}

// ── Sheet drawing ───────────────────────────────────────────────────────────

/** One sheet with its parts (their real outline inside the space each takes) and the off-cut. */
export function SheetView({ sheet, flats, colors, labels, maxHeight = 420 }: { sheet: Pick<Sheet, "stockKey" | "l" | "w" | "placements" | "offcut" | "remnantLot">; flats: Record<string, FlatPattern | null | undefined>; colors: Record<string, string>; labels?: Record<string, string>; maxHeight?: number }) {
  const stroke = Math.max(sheet.l, sheet.w) / 500;
  return (
    <svg viewBox={`${-stroke * 2} ${-stroke * 2} ${sheet.l + stroke * 4} ${sheet.w + stroke * 4}`} style={{ width: "100%", maxHeight }} className="block" role="img" aria-label={tr("Sheet {l} × {w} mm", { l: num(sheet.l, 0), w: num(sheet.w, 0) })}>
      <defs>
        <pattern id={`hatch-${sheet.stockKey}`} width={stroke * 12} height={stroke * 12} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={stroke * 12} stroke="var(--ok)" strokeWidth={stroke * 2} opacity="0.5" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={sheet.l} height={sheet.w} fill="var(--panel-2)" stroke="var(--muted)" strokeWidth={stroke} rx={stroke * 2} />
      {sheet.offcut && (
        <g>
          <rect x={sheet.l - sheet.offcut.l} y={0} width={sheet.offcut.l} height={sheet.offcut.w} fill={`url(#hatch-${sheet.stockKey})`} stroke="var(--ok)" strokeWidth={stroke} strokeDasharray={`${stroke * 6} ${stroke * 4}`} />
          {sheet.offcut.l > sheet.l * 0.12 && (
            <text x={sheet.l - sheet.offcut.l / 2} y={sheet.w / 2} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(sheet.w / 9, sheet.offcut.l / 14)} fill="var(--ok)" fontWeight="600">
              {sheet.remnantLot ?? tr("Off-cut")} · {num(sheet.offcut.l, 0)} × {num(sheet.offcut.w, 0)}
            </text>
          )}
        </g>
      )}
      {sheet.placements.map((p, i) => {
        const f = flats[p.key];
        const c = colors[p.key] ?? "var(--accent)";
        const t = p.rot === 90 ? `translate(${p.x + p.w} ${p.y}) rotate(90)` : `translate(${p.x} ${p.y})`;
        return (
          <g key={i}>
            <rect x={p.x} y={p.y} width={p.w} height={p.h} fill={c} opacity={0.1} />
            {f ? (
              <g transform={t}>
                {f.paths.map((d, k) => (
                  <path key={k} d={d} fill="none" stroke={c} strokeWidth={stroke * 1.2} vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1.2 }} />
                ))}
              </g>
            ) : (
              <rect x={p.x} y={p.y} width={p.w} height={p.h} fill="none" stroke={c} strokeWidth={stroke} />
            )}
            {labels?.[p.key] && Math.min(p.w, p.h) > sheet.w / 10 && (
              <text x={p.x + p.w / 2} y={p.y + p.h / 2} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(p.w / 7, p.h / 4, sheet.w / 26)} fill={c} fontWeight="600">
                {labels[p.key]}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function SheetCaption({ sheet, n, lotLabel, uom }: { sheet: Sheet; n: number; lotLabel: string; uom: string }) {
  void uom;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
      <span className="font-semibold">{tr("Sheet {n}", { n })}</span>
      {/* i18n-ignore: unit symbols */}
      <span className="num text-muted">{`${num(sheet.l, 0)} × ${num(sheet.w, 0)} mm`}</span>
      {sheet.remnant ? <Badge tone="ok">{tr("Remnant {lot}", { lot: lotLabel })}</Badge> : sheet.lotId ? <Badge>{tr("Lot {lot}", { lot: lotLabel })}</Badge> : <Badge tone="warn">{tr("To buy")}</Badge>}
      <span className="text-muted">{trn(sheet.placements.length, "{n} part", "{n} parts")}</span>
      <span className="text-muted">{tr("{pct}% of the sheet covered", { pct: num((sheet.partArea / (sheet.l * sheet.w)) * 100, 0) })}</span>
    </div>
  );
}

function SheetList({ sheets, flats, colors, labels, lotLabel, uom }: { sheets: Sheet[]; flats: Record<string, FlatPattern | null | undefined>; colors: Record<string, string>; labels: Record<string, string>; lotLabel: (s: Sheet) => string; uom: string }) {
  // Identical sheets (same stock, same layout) are drawn once with a count.
  const groups: { sheet: Sheet; count: number; first: number }[] = [];
  sheets.forEach((s, i) => {
    const sig = JSON.stringify([s.l, s.w, s.remnant, !!s.lotId, s.offcut, s.placements]);
    const g = groups.find((x) => JSON.stringify([x.sheet.l, x.sheet.w, x.sheet.remnant, !!x.sheet.lotId, x.sheet.offcut, x.sheet.placements]) === sig && !s.remnantLot);
    if (g) g.count++;
    else groups.push({ sheet: s, count: 1, first: i + 1 });
  });
  return (
    <div className="grid gap-4">
      {groups.map((g) => (
        <div key={g.first} className="rounded-xl bg-panel p-3 ring-1 ring-line/70">
          <div className="mb-2 flex items-center justify-between gap-2">
            <SheetCaption sheet={g.sheet} n={g.first} lotLabel={lotLabel(g.sheet)} uom={uom} />
            {g.count > 1 && <Badge tone="accent">× {g.count}</Badge>}
          </div>
          <SheetView sheet={g.sheet} flats={flats} colors={colors} labels={labels} />
        </div>
      ))}
    </div>
  );
}

// ── List ────────────────────────────────────────────────────────────────────

export function NestingPage() {
  const [sp, setSp] = useSearchParams();
  const view = sp.get("view") ?? "todo";
  const [pick, setPick] = useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        title={tr("Nesting")}
        sub={tr("Lay sheet-metal parts from several jobs out on sheets: sheets needed, yield, off-cuts, and one step to issue the sheets and count the parts.")}
        actions={
          <>
            <ViewTabs views={[{ key: "todo", label: tr("To nest") }, { key: "nests", label: tr("Nests") }]} value={view} onChange={(v) => setSp({ view: v })} />
            <Button onClick={() => setPick(true)}>
              <Plus className="h-4 w-4" /> {tr("Plan a nest from jobs")}
            </Button>
            <ButtonLink to="/nesting/quick" variant="primary"><FileUp className="h-4 w-4" /> {tr("Nest DXF files")}</ButtonLink>
          </>
        }
      />
      {view === "todo" ? <ToNest /> : <NestList />}
      <PickModal open={pick} onClose={() => setPick(false)} />
    </div>
  );
}

function ToNest() {
  const q = useQuery({ queryKey: ["nest-candidates"], queryFn: () => api<{ groups: Group[] }>("/nests/candidates") });
  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <Card pad={false}>
      <Table
        head={[tr("Sheet"), tr("Machine"), R(tr("Jobs")), R(tr("Parts")), tr("First due"), "", ""]}
        empty={
          <div className="mx-auto max-w-xl space-y-4 py-6 text-center">
            <div>
              <div className="font-medium">{tr("No job is waiting to be nested")}</div>
              <div className="mt-1 text-sm text-muted">{tr("You can nest straight from DXF files now, without an order or a job.")}</div>
            </div>
            <ButtonLink to="/nesting/quick" variant="primary"><FileUp className="h-4 w-4" /> {tr("Nest DXF files")}</ButtonLink>
            <div className="text-left text-sm text-muted">
              <div className="font-medium text-ink">{tr("To see jobs here:")}</div>
              <ol className="mt-1 list-decimal space-y-1 pl-5">
                <li>{tr("Material: count it in sheets, m² or sq ft, and set its sheet size (Parts → the material → Sheet).")}</li>
                <li>{tr("Part: put that sheet in its bill of material, a cutting machine as its first step, and upload its DXF (Parts → the part → Flat pattern).")}</li>
                <li>{tr("Quote the part, mark the quote won, and its job appears here.")}</li>
              </ol>
            </div>
          </div>
        }
      >
        {q.data.groups.map((g) => (
          <tr key={`${g.itemId}-${g.workCenterId}`}>
            <Td>
              <div className="font-medium">{g.partNumber}</div>
              <div className="text-xs text-muted">{g.description} · {sheetSize(g.sheetL, g.sheetW, g.thickness)}</div>
            </Td>
            <Td>{g.workCenterName}</Td>
            <Td right className="num">{g.jobs}</Td>
            <Td right className="num">{num(g.parts, 0)}</Td>
            <Td className={cx("num", isPast(g.firstDue) && "text-bad")}>{date(g.firstDue)}</Td>
            <Td>{g.noFlat > 0 && <Badge tone="warn">{trn(g.noFlat, "{n} part needs a flat pattern", "{n} parts need a flat pattern")}</Badge>}</Td>
            <Td right>
              <ButtonLink to={`/nesting/new${qs({ itemId: g.itemId, workCenterId: g.workCenterId })}`} variant="primary">{tr("Plan a nest")}</ButtonLink>
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function NestList() {
  const q = useQuery({ queryKey: ["nests"], queryFn: () => api<NestRow[]>("/nests") });
  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <Card pad={false}>
      <Table head={[tr("Nest"), tr("Sheet"), tr("Machine"), R(tr("Jobs")), R(tr("Parts")), R(tr("Sheets")), R(tr("Yield")), tr("Status"), tr("Planned")]} empty={tr("No nests yet. Plan one from the To nest list.")}>
        {q.data.map((n) => (
          <tr key={n.id}>
            <Td><Link to={`/nesting/${n.id}`} className="num font-medium text-accent hover:underline">{n.number}</Link></Td>
            <Td><div>{n.partNumber}</div><div className="text-xs text-muted">{n.materialDescription}</div></Td>
            <Td>{n.workCenterName}</Td>
            <Td right className="num">{n.jobs}</Td>
            <Td right className="num">{num(n.parts, 0)}</Td>
            <Td right className="num">{n.sheets}{n.status === "planned" && n.toBuy > 0 && <span className="ml-1 text-warn">({tr("{n} to buy", { n: n.toBuy })})</span>}</Td>
            <Td right className="num">{num(n.yieldPct, 1)}%</Td>
            <Td><Status value={n.status} text={nestStatus(n.status)} /></Td>
            <Td className="num text-muted">{date(n.createdAt)}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

const nestStatus = (s: string) => ({ planned: tr("Planned"), cut: tr("Cut"), cancelled: tr("Cancelled") })[s] ?? s;

/** Start a nest for any sheet material and machine, even with nothing suggested. */
function PickModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const mats = useQuery({ queryKey: ["nest-candidates"], queryFn: () => api<{ groups: Group[]; materials: { id: string; partNumber: string; description: string; sheetL: number | null; sheetW: number | null; thickness: number | null }[] }>("/nests/candidates"), enabled: open });
  const wcs = useQuery({ queryKey: ["work-centers"], queryFn: () => api<{ id: string; code: string; name: string; active: boolean }[]>("/work-centers"), enabled: open });
  const [itemId, setItemId] = useState("");
  const [wcId, setWcId] = useState("");
  return (
    <Modal open={open} title={tr("Plan a nest")} onClose={onClose}>
      <div className="space-y-3">
        <label className="block text-sm">
          <span className="mb-1 block text-muted">{tr("Sheet material")}</span>
          <Select value={itemId} onChange={(e) => setItemId(e.target.value)} className="w-full">
            <option value="">{tr("Choose…")}</option>
            {mats.data?.materials.map((m) => (
              <option key={m.id} value={m.id}>{m.partNumber} · {m.description} {m.sheetL ? `(${sheetSize(m.sheetL, m.sheetW, m.thickness)})` : `(${tr("no sheet size")})`}</option>
            ))}
          </Select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">{tr("Cutting machine")}</span>
          <Select value={wcId} onChange={(e) => setWcId(e.target.value)} className="w-full">
            <option value="">{tr("Choose…")}</option>
            {wcs.data?.filter((w) => w.active).map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
          </Select>
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <Button variant="primary" disabled={!itemId || !wcId} onClick={() => nav(`/nesting/new${qs({ itemId, workCenterId: wcId })}`)}>{tr("Continue")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ── New nest ────────────────────────────────────────────────────────────────

export function NewNestPage() {
  const [sp] = useSearchParams();
  const itemId = sp.get("itemId") ?? "";
  const workCenterId = sp.get("workCenterId") ?? "";
  const nav = useNavigate();
  const qc = useQueryClient();
  const cands = useQuery({ queryKey: ["nest-candidates", itemId, workCenterId], queryFn: () => api<Candidates>(`/nests/candidates${qs({ itemId, workCenterId })}`), enabled: !!itemId && !!workCenterId });
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [gap, setGap] = useState("5");
  const [margin, setMargin] = useState("10");
  const [keepOffcuts, setKeepOffcuts] = useState(true);
  const [useRemnants, setUseRemnants] = useState(true);
  const [notes, setNotes] = useState("");

  // Every job with a flat pattern starts ticked, at all its parts left.
  useEffect(() => {
    if (!cands.data) return;
    setChosen(Object.fromEntries(cands.data.jobs.filter((j) => j.flat).map((j) => [j.jobId, String(j.remaining)])));
  }, [cands.data]);

  const body = useMemo(
    () => ({
      itemId, workCenterId,
      lines: Object.entries(chosen).filter(([, q]) => Number(q) > 0).map(([jobId, q]) => ({ jobId, quantity: Number(q) })),
      gap: Number(gap || 0), margin: Number(margin || 0), keepOffcuts, useRemnants, notes: notes || null,
    }),
    [itemId, workCenterId, chosen, gap, margin, keepOffcuts, useRemnants, notes],
  );
  const ready = !!cands.data?.material.sheetL && cands.data.material.nestable && body.lines.length > 0;
  const previewKey = JSON.stringify({ ...body, notes: undefined });
  const [debounced, setDebounced] = useState(previewKey);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(previewKey), 350);
    return () => clearTimeout(t);
  }, [previewKey]);
  const preview = useQuery({ queryKey: ["nest-preview", debounced], queryFn: () => api<Plan>("/nests/preview", "POST", JSON.parse(debounced)), enabled: ready && debounced === previewKey, retry: false, placeholderData: (p) => p });
  const save = useMutation({
    mutationFn: () => api<{ id: string }>("/nests", "POST", body),
    onSuccess: (n) => {
      qc.invalidateQueries({ queryKey: ["nests"] });
      qc.invalidateQueries({ queryKey: ["nest-candidates"] });
      nav(`/nesting/${n.id}`);
    },
  });

  if (!itemId || !workCenterId) return <ErrorNote error={new Error(tr("Choose a sheet material and a machine first"))} />;
  if (cands.error) return <ErrorNote error={cands.error} />;
  if (!cands.data) return <Loading />;
  const { material, workCenter, jobs } = cands.data;
  const colors = Object.fromEntries(jobs.map((j, i) => [j.jobId, HUES[i % HUES.length]!]));
  const flats = Object.fromEntries(jobs.map((j) => [j.jobId, j.flat]));
  const labels = Object.fromEntries(jobs.map((j) => [j.jobId, j.jobNumber]));
  const p = preview.data;

  return (
    <div className="space-y-5">
      <DetailTitle
        parent={{ to: "/nesting", label: tr("Nesting") }}
        title={tr("New nest")}
        sub={`${material.partNumber} · ${material.description} · ${sheetSize(material.sheetL, material.sheetW, material.thickness)} · ${workCenter.name}`}
        actions={
          <Button variant="primary" disabled={!ready || !p || preview.isFetching || save.isPending} onClick={() => save.mutate()}>
            <Layers className="h-4 w-4" /> {save.isPending ? tr("Saving…") : tr("Save nest")}
          </Button>
        }
      />
      <ErrorNote error={save.error} />
      {!material.nestable && <ErrorNote error={new Error(tr("{part} is stocked in {unit}. Nesting needs sheets counted as sheets or as an area (sheet, m², sq ft): change the material's unit first.", { part: material.partNumber, unit: material.uom }))} />}
      {!material.sheetL && (
        <div className="rounded-xl bg-warn-soft p-4 text-sm">
          {tr("Set the full sheet size of {part} first (Parts → {part} → Sheet)", { part: material.partNumber })}{" "}
          <Link to={`/items/${material.id}?tab=sheet`} className="font-medium text-accent hover:underline">{tr("Open {part}", { part: material.partNumber })}</Link>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card title={tr("Jobs to nest")} pad={false}>
          <Table head={["", tr("Job"), tr("Part"), tr("Due"), R(tr("Left to nest")), R(tr("Nest now")), tr("Flat pattern")]} empty={
            <div className="space-y-3 py-4 text-center">
              <div>{tr("No open job has a step on {machine} that uses {part}.", { machine: workCenter.name, part: material.partNumber })}</div>
              <ButtonLink to={`/nesting/quick${qs({ itemId: material.id })}`} variant="primary">{tr("Nest DXF files on this sheet")}</ButtonLink>
            </div>
          }>
            {jobs.map((j) => {
              const on = chosen[j.jobId] != null;
              return (
                <tr key={j.jobId} className={cx(!on && "opacity-60")}>
                  <Td>
                    <input
                      type="checkbox"
                      aria-label={tr("Nest {job}", { job: j.jobNumber })}
                      disabled={!j.flat}
                      checked={on}
                      onChange={(e) => {
                        const next = { ...chosen };
                        if (e.target.checked) next[j.jobId] = String(j.remaining);
                        else delete next[j.jobId];
                        setChosen(next);
                      }}
                    />
                  </Td>
                  <Td>
                    <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: colors[j.jobId] }} />
                    <Link to={`/jobs/${j.jobId}`} className="num font-medium text-accent hover:underline">{j.jobNumber}</Link>
                    {j.jobStatus === "planned" && <span className="ml-1.5 text-xs text-muted">{tr("not released")}</span>}
                  </Td>
                  <Td><div>{j.partNumber ?? "—"}</div><div className="max-w-56 truncate text-xs text-muted">{j.description}</div></Td>
                  <Td className={cx("num", isPast(j.dueDate) && "text-bad")}>{date(j.dueDate)}</Td>
                  <Td right className="num">{num(j.remaining, 0)}</Td>
                  <Td right>
                    <Input type="number" min={1} max={j.remaining} step={1} className="w-20 text-right" disabled={!on} value={chosen[j.jobId] ?? ""} onChange={(e) => setChosen({ ...chosen, [j.jobId]: e.target.value })} />
                  </Td>
                  <Td>
                    {j.flat ? (
                      <span className="num text-muted">{num(j.flat.w, 0)} × {num(j.flat.h, 0)}</span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-2">
                        {j.itemId && <FlatUpload itemId={j.itemId} />}
                        {j.itemId && <Link to={`/items/${j.itemId}?tab=sheet`} className="text-sm text-accent hover:underline">{tr("or a blank size")}</Link>}
                      </span>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
        </Card>
        <Card title={tr("Settings")}>
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <label>
                <span className="mb-1 block text-muted">{tr("Gap between parts, mm")}</span>
                <Input type="number" min={0} step="any" value={gap} onChange={(e) => setGap(e.target.value)} />
              </label>
              <label>
                <span className="mb-1 block text-muted">{tr("Edge margin, mm")}</span>
                <Input type="number" min={0} step={1} value={margin} onChange={(e) => setMargin(e.target.value)} />
              </label>
            </div>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={useRemnants} onChange={(e) => setUseRemnants(e.target.checked)} />
              <span>{tr("Use remnants in stock first")}</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={keepOffcuts} onChange={(e) => setKeepOffcuts(e.target.checked)} />
              <span>{tr("Keep the off-cut at the end of a sheet as a remnant (300 mm or more)")}</span>
            </label>
            <label className="block">
              <span className="mb-1 block text-muted">{tr("Note for the operator")}</span>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <p className="text-xs leading-relaxed text-muted">{tr("Each part takes its bounding box plus the gap, turned 90° when that fits better. This plans sheets, cost and stock; the machine's own nesting program may still fit odd shapes closer.")}</p>
          </div>
        </Card>
      </div>

      {preview.error && <ErrorNote error={preview.error} />}
      {ready && !p && !preview.error && <Loading rows={3} />}
      {p && !preview.error && <PlanResult plan={p} colors={colors} flats={flats} labels={labels} busy={preview.isFetching} />}
    </div>
  );
}

function PlanResult({ plan, colors, flats, labels, busy }: { plan: Plan; colors: Record<string, string>; flats: Record<string, FlatPattern | null>; labels: Record<string, string>; busy: boolean }) {
  const s = plan.summary;
  const u = plan.material.uom;
  return (
    <div className={cx("space-y-4 transition-opacity", busy && "opacity-60")}>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <MetricCard label={tr("Sheets")} value={s.sheets} tone={s.toBuy ? "warn" : "ok"} note={[s.fromStock && tr("{n} from stock", { n: s.fromStock }), s.remnants && tr("{n} remnants", { n: s.remnants }), s.toBuy && tr("{n} to buy", { n: s.toBuy })].filter(Boolean).join(" · ")} />
        <MetricCard label={tr("Yield")} value={`${num(s.yieldPct, 1)}%`} tone={s.yieldPct < 60 ? "warn" : "ok"} note={tr("Part area ÷ sheet used")} />
        <MetricCard label={tr("Material")} value={`${num(s.material, 2)} ${u}`} tone="line" note={tr("Bill of material said {qty} {unit}", { qty: num(s.estimate, 2), unit: u })} />
        <MetricCard label={tr("Sheet cost")} value={money(s.materialCost)} tone="line" note={trn(s.offcuts.length, "{n} off-cut kept", "{n} off-cuts kept")} />
        <MetricCard label={tr("Machine time")} value={`${num(s.hours, 2)} h`} tone="line" note={tr("{parts} parts · {cut} m cut · {pierces} pierces", { parts: num(s.parts, 0), cut: num(s.cut / 1000, 1), pierces: num(s.pierces, 0) })} />
      </div>
      <Card title={tr("Material per job")} pad={false}>
        <Table head={[tr("Job"), tr("Part"), R(tr("Parts")), R(tr("Sheet used")), R(tr("Was estimated")), R(tr("Machine time"))]}>
          {plan.lines.map((l) => (
            <tr key={l.jobId}>
              <Td><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: colors[l.jobId] }} /><span className="num">{l.jobNumber}</span></Td>
              <Td>{l.partNumber ?? l.description}</Td>
              <Td right className="num">{num(l.quantity, 0)}</Td>
              <Td right className="num">{num(l.sheetQty, 3)} {u}</Td>
              <Td right className="num text-muted">{num(l.estimateQty, 3)} {u}</Td>
              <Td right className="num">{num(l.hours, 2)} h</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <SheetList sheets={plan.layout} flats={flats} colors={colors} labels={labels} uom={u} lotLabel={(sh) => (sh.lotId ? plan.lots[sh.lotId] ?? "" : "")} />
    </div>
  );
}

// ── One nest ────────────────────────────────────────────────────────────────

export function NestPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["nest", id], queryFn: () => api<NestDetail>(`/nests/${id}`) });
  const [cutOpen, setCutOpen] = useState(false);
  const [hours, setHours] = useState("");
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["nest", id] });
    qc.invalidateQueries({ queryKey: ["nests"] });
    qc.invalidateQueries({ queryKey: ["nest-candidates"] });
  };
  const cut = useMutation({
    mutationFn: () => api<{ remnants: string[] }>(`/nests/${id}/cut`, "POST", { hours: hours === "" ? null : Number(hours) }),
    onSuccess: () => (setCutOpen(false), refresh()),
  });
  const cancel = useMutation({ mutationFn: () => api(`/nests/${id}/cancel`, "POST"), onSuccess: refresh });
  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <Loading />;
  const n = q.data;
  const u = n.material.uom;
  const colors = Object.fromEntries(n.lines.map((l, i) => [l.jobId, HUES[i % HUES.length]!]));
  const flats = Object.fromEntries(n.lines.map((l) => [l.jobId, l.flat]));
  const labels = Object.fromEntries(n.lines.map((l) => [l.jobId, l.jobNumber]));
  const changed = changedFlats(n.layout, flats);
  const toBuy = n.layout.filter((s) => !s.lotId).length;
  const notReleased = n.lines.filter((l) => !["released", "in_progress"].includes(l.jobStatus));
  const material = n.lines.reduce((a, l) => a + l.sheetQty, 0);
  const parts = n.lines.reduce((a, l) => a + l.quantity, 0);
  const offcuts = n.layout.filter((s) => s.offcut).length;

  return (
    <div className="space-y-5">
      <DetailTitle
        parent={{ to: "/nesting?view=nests", label: tr("Nesting") }}
        title={n.number}
        badge={<Status value={n.status} text={nestStatus(n.status)} />}
        sub={`${n.material.partNumber} · ${n.material.description} · ${sheetSize(n.material.sheetL, n.material.sheetW, n.material.thickness)} · ${n.workCenter.name}`}
        actions={
          <>
            {n.status !== "cancelled" && (
              <>
                <Button
                  onClick={() =>
                    printCutSheet({
                      title: tr("Cut sheet {nest}", { nest: n.number }),
                      sub: `${n.material.partNumber} · ${n.material.description}${n.material.thickness ? ` · ${num(n.material.thickness, 1)} mm` : ""} · ${n.workCenter.name}`,
                      notes: n.notes,
                      sheets: n.layout.map((s) => ({ ...s, lot: s.lotNumber ?? (s.lotId ? n.lots[s.lotId]?.lotNumber : undefined) ?? tr("To buy") })),
                      flats, labels,
                      parts: Object.fromEntries(n.lines.map((l) => [l.jobId, { name: l.partNumber ?? l.description, detail: l.description }])),
                    })
                  }
                  disabled={changed.length > 0}
                >
                  <Printer className="h-4 w-4" /> {tr("Print cut sheet")}
                </Button>
                <Button disabled={changed.length > 0} onClick={() => downloadNestDxf(n.number, n.layout, flats, labels)}><Download className="h-4 w-4" /> {tr("Download DXF")}</Button>
              </>
            )}
            {n.status === "planned" && (<>
              <Button variant="primary" onClick={() => (cut.reset(), setHours(""), setCutOpen(true))}>
                <Scissors className="h-4 w-4" /> {tr("Mark as cut")}
              </Button>
              <MoreMenu items={[{ label: tr("Cancel nest"), danger: true, onClick: () => cancel.mutate() }]} />
            </>)}
          </>
        }
      />
      <ErrorNote error={cancel.error} />
      {changed.length > 0 && n.status !== "cancelled" && (
        <ErrorNote error={new Error(tr("The flat pattern of {parts} changed after this nest was laid out, so its DXF would be wrong. Cancel the nest and plan it again.", { parts: n.lines.filter((l) => changed.includes(l.jobId)).map((l) => l.partNumber ?? l.jobNumber).join(", ") }))} />
      )}
      {n.status === "planned" && toBuy > 0 && (
        <div className="rounded-xl bg-warn-soft p-4 text-sm">
          {trn(toBuy, "{n} sheet of {part} is not in stock yet. It is on the buying plan; receive it before cutting.", "{n} sheets of {part} are not in stock yet. They are on the buying plan; receive them before cutting.", { part: n.material.partNumber })}{" "}
          <Link to="/purchasing" className="font-medium text-accent hover:underline">{tr("Open the buying plan")}</Link>
        </div>
      )}
      {n.notes && <div className="rounded-xl bg-panel-2 p-3 text-sm"><span className="text-muted">{tr("Note")}: </span>{n.notes}</div>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <MetricCard label={tr("Sheets")} value={n.sheets} tone={n.status === "planned" && toBuy ? "warn" : "ok"} note={toBuy && n.status === "planned" ? tr("{n} to buy", { n: toBuy }) : trn(offcuts, "{n} off-cut kept", "{n} off-cuts kept")} />
        <MetricCard label={tr("Yield")} value={`${num(n.yieldPct, 1)}%`} tone={n.yieldPct < 60 ? "warn" : "ok"} note={tr("Part area ÷ sheet used")} />
        <MetricCard label={tr("Parts")} value={num(parts, 0)} tone="line" note={trn(n.lines.length, "From {n} job", "From {n} jobs")} />
        <MetricCard label={tr("Material")} value={`${num(material, 2)} ${u}`} tone="line" note={money(n.materialCost)} />
        <MetricCard label={tr("Machine time")} value={`${num(n.actualHours ?? n.estimatedHours, 2)} h`} tone="line" note={n.actualHours != null ? tr("Booked when cut") : tr("Estimated")} />
      </div>

      <Card title={tr("Jobs in this nest")} pad={false}>
        <Table head={[tr("Job"), tr("Part"), tr("Due"), R(tr("Parts")), R(tr("Sheet")), R(tr("Machine time")), tr("Cut step")]}>
          {n.lines.map((l) => (
            <tr key={l.id}>
              <Td>
                <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: colors[l.jobId] }} />
                <Link to={`/jobs/${l.jobId}`} className="num font-medium text-accent hover:underline">{l.jobNumber}</Link>
              </Td>
              <Td><div>{l.partNumber ?? "—"}</div><div className="max-w-64 truncate text-xs text-muted">{l.description}</div></Td>
              <Td className={cx("num", isPast(l.dueDate) && n.status === "planned" && "text-bad")}>{date(l.dueDate)}</Td>
              <Td right className="num">{num(l.quantity, 0)}</Td>
              <Td right className="num">{num(l.sheetQty, 3)} {u}</Td>
              <Td right className="num">{num(l.hours, 2)} h</Td>
              <Td>
                <span className="num text-muted">{tr("Step {n}", { n: l.opSequence })}</span>{" "}
                {n.status === "planned" && !["released", "in_progress"].includes(l.jobStatus) ? <Badge tone="warn">{tr("Release the job")}</Badge> : <Status value={l.opStatus} />}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      <SheetList sheets={n.layout} flats={flats} colors={colors} labels={labels} uom={u} lotLabel={(s) => s.lotNumber ?? (s.lotId ? n.lots[s.lotId]?.lotNumber ?? "" : "")} />

      <Card title={tr("History")}>
        <ul className="space-y-1.5 text-sm">
          {n.log.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-2">
              <span className="num text-muted">{new Date(e.at).toLocaleString()}</span>
              <span>{logText(e.action, e.data)}</span>
              {e.user && <span className="text-muted">· {e.user}</span>}
            </li>
          ))}
        </ul>
      </Card>

      <Modal open={cutOpen} title={tr("Mark {nest} as cut", { nest: n.number })} onClose={() => setCutOpen(false)}>
        <div className="space-y-3 text-sm">
          <p>{tr("This issues the sheets to the jobs (oldest lots first, remnants as planned), keeps the off-cuts as remnant lots, counts the parts good at each job's cut step and books the machine time.")}</p>
          {notReleased.length > 0 && <ErrorNote error={new Error(tr("Release these jobs first: {jobs}", { jobs: notReleased.map((l) => l.jobNumber).join(", ") }))} />}
          <label className="block">
            <span className="mb-1 block text-muted">{tr("Machine hours to book")}</span>
            <Input type="number" min={0} step="any" placeholder={num(n.estimatedHours, 2)} value={hours} onChange={(e) => setHours(e.target.value)} />
            <span className="mt-1 block text-xs text-muted">{tr("Empty books the estimate. Enter 0 when the operator clocked the time on the job steps.")}</span>
          </label>
          <ErrorNote error={cut.error} />
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={() => setCutOpen(false)}>{tr("Cancel")}</Button>
            <Button variant="primary" disabled={cut.isPending} onClick={() => cut.mutate()}>{cut.isPending ? tr("Saving…") : tr("Mark as cut")}</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function logText(action: string, d: Record<string, unknown>) {
  if (action === "created") return d.toBuy ? tr("Nest planned: {sheets} sheets, {toBuy} to buy, yield {yield}%", { sheets: String(d.sheets), toBuy: String(d.toBuy), yield: num(Number(d.yield), 1) }) : tr("Nest planned: {sheets} sheets, yield {yield}%", { sheets: String(d.sheets), yield: num(Number(d.yield), 1) });
  if (action === "cut") return d.remnants ? tr("Cut: {sheets} sheets issued, {hours} h booked, remnants {remnants}", { sheets: String(d.sheets), hours: num(Number(d.hours), 2), remnants: String(d.remnants) }) : tr("Cut: {sheets} sheets issued, {hours} h booked", { sheets: String(d.sheets), hours: num(Number(d.hours), 2) });
  if (action === "cancelled") return tr("Nest cancelled");
  return action;
}

// ── Part: flat pattern; material: sheet size ────────────────────────────────

type Usage = { materialId: string; partNumber: string; description: string; uom: string; unitCost: number; sheetL: number | null; sheetW: number | null; thickness: number | null; nestable: boolean; bomPerPart: number; perSheet: number | null; perPart: number | null };

/** The part's flat pattern (from a DXF or a blank size) and how many fit a sheet. */
export function PartFlat({ itemId, flat, files, onUseInBom }: { itemId: string; flat: FlatPattern | null; files: { id: string; fileName: string }[]; onUseInBom: (materialId: string, perPart: number) => void }) {
  const qc = useQueryClient();
  const dxfs = files.filter((f) => /\.dxf$/i.test(f.fileName));
  const [fileId, setFileId] = useState("");
  const [units, setUnits] = useState("");
  const [w, setW] = useState(flat?.source === "rect" ? String(flat.w) : "");
  const [h, setH] = useState(flat?.source === "rect" ? String(flat.h) : "");
  const usage = useQuery({ queryKey: ["sheet-usage", itemId, flat?.w, flat?.h], queryFn: () => api<Usage[]>(`/items/${itemId}/sheet-usage`) });
  const save = useMutation({
    mutationFn: (body: unknown) => api<{ flat: FlatPattern | null }>(`/items/${itemId}/flat`, "PUT", body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["item", itemId] });
      qc.invalidateQueries({ queryKey: ["sheet-usage", itemId] });
    },
  });
  const chosen = fileId || dxfs[0]?.id || "";
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-h-48 items-center justify-center rounded-xl bg-panel-2 p-3">
          {flat ? (
            <svg viewBox={`${-flat.w * 0.03} ${-flat.h * 0.03} ${flat.w * 1.06} ${flat.h * 1.06}`} className="max-h-64 w-full" role="img" aria-label={tr("Flat pattern")}>
              {flat.paths.map((d, i) => <path key={i} d={d} fill="none" stroke="var(--accent)" vectorEffect="non-scaling-stroke" strokeWidth={1.5} />)}
            </svg>
          ) : (
            <div className="max-w-sm space-y-3 text-center text-sm text-muted">
              <div>{tr("No flat pattern yet. Upload the part's DXF or give its blank size, so it can be nested on sheets.")}</div>
              <FlatUpload itemId={itemId} primary />
            </div>
          )}
        </div>
        <div className="space-y-2 text-sm">
          {flat && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {/* i18n-ignore: unit symbols */}
              <dt className="text-muted">{tr("Size")}</dt><dd className="num">{`${num(flat.w, 1)} × ${num(flat.h, 1)} mm`}</dd>
              <dt className="text-muted">{tr("Area")}</dt><dd className="num">{num(flat.area / 1e6, 4)} m²{!flat.areaExact && <span className="text-muted"> ({tr("box")})</span>}</dd>
              <dt className="text-muted">{tr("Cut length")}</dt><dd className="num">{mm(flat.cut)}</dd>
              <dt className="text-muted">{tr("Pierces")}</dt><dd className="num">{flat.pierces}</dd>
              <dt className="text-muted">{tr("From")}</dt><dd className="truncate">{flat.source === "dxf" ? `${flat.fileName ?? "DXF"} (${flat.units})` : tr("Blank size")}</dd>
            </dl>
          )}
          {flat && <FlatNotes flat={flat} />}
        </div>
      </div>

      <div className="grid gap-4 2xl:grid-cols-2">
        <div className="rounded-xl p-3 ring-1 ring-line/70">
          <div className="mb-2 text-sm font-medium">{tr("From the part's DXF")}</div>
          {dxfs.length ? (
            <div className="flex flex-wrap items-end gap-2">
              <Select value={chosen} onChange={(e) => setFileId(e.target.value)} className="min-w-40 flex-1">
                {dxfs.map((f) => <option key={f.id} value={f.id}>{f.fileName}</option>)}
              </Select>
              <Select value={units} onChange={(e) => setUnits(e.target.value)} aria-label={tr("Drawing units")}>
                <option value="">{tr("Units from the file")}</option>
                {["mm", "in", "cm"].map((u) => <option key={u} value={u}>{u}</option>)}
              </Select>
              <Button type="button" variant="primary" disabled={save.isPending} onClick={() => save.mutate({ source: "dxf", attachmentId: chosen, units: units || null })}>{tr("Use this DXF")}</Button>
              <FlatUpload itemId={itemId} />
            </div>
          ) : (
            <FlatUpload itemId={itemId} />
          )}
        </div>
        <div className="rounded-xl p-3 ring-1 ring-line/70">
          <div className="mb-2 text-sm font-medium">{tr("Or a rectangular blank")}</div>
          <div className="flex flex-wrap items-end gap-2">
            <Input type="number" min={0} step="any" placeholder={tr("Length, mm")} className="w-28" value={w} onChange={(e) => setW(e.target.value)} />
            <span className="pb-2 text-muted">×</span>
            <Input type="number" min={0} step="any" placeholder={tr("Width, mm")} className="w-28" value={h} onChange={(e) => setH(e.target.value)} />
            <Button type="button" disabled={save.isPending || !(Number(w) > 0 && Number(h) > 0)} onClick={() => save.mutate({ source: "rect", w: Number(w), h: Number(h) })}>{tr("Use blank size")}</Button>
            {flat && <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ source: "none" })}>{tr("Remove")}</Button>}
          </div>
        </div>
      </div>
      <ErrorNote error={save.error} />

      {flat && usage.data && usage.data.length > 0 && (
        <Table head={[tr("Sheet material"), tr("Sheet"), R(tr("Parts per sheet")), R(tr("Per part, nested")), R(tr("Bill of material")), ""]}>
          {usage.data.map((m) => (
            <tr key={m.materialId}>
              <Td><div>{m.partNumber}</div><div className="text-xs text-muted">{m.description}</div></Td>
              <Td className="num">
                {m.sheetL ? sheetSize(m.sheetL, m.sheetW, m.thickness) : <Link to={`/items/${m.materialId}?tab=sheet`} className="text-warn hover:underline">{tr("Set the sheet size")}</Link>}
                {!m.nestable && <div className="text-xs text-warn">{tr("Unit {unit} is not a sheet or an area", { unit: m.uom })}</div>}
              </Td>
              <Td right className="num">{m.perSheet ?? "—"}</Td>
              <Td right className="num">{m.perPart != null ? `${num(m.perPart, 4)} ${m.uom}` : "—"}</Td>
              <Td right className={cx("num", m.perPart != null && Math.abs(m.bomPerPart - m.perPart) / m.perPart > 0.1 && "text-warn")}>{num(m.bomPerPart, 4)} {m.uom}</Td>
              <Td right>
                {m.perPart != null && Math.abs(m.bomPerPart - m.perPart) > 1e-4 && (
                  <Button type="button" onClick={() => onUseInBom(m.materialId, m.perPart!)}>{tr("Use in bill of material")}</Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {flat && usage.data && usage.data.length > 0 && <p className="text-xs text-muted">{tr("Per part, nested: one full sheet shared by the parts that fit on it, no scrap added. Using it in the bill of material sets scrap to 0; save the part to keep it.")}</p>}
    </div>
  );
}

/** A sheet material's full sheet size and thickness. */
export function MaterialSheet({ itemId, uom, sheetL, sheetW, thickness }: { itemId: string; uom: string; sheetL: number | null; sheetW: number | null; thickness: number | null }) {
  const qc = useQueryClient();
  const [l, setL] = useState(sheetL ? String(sheetL) : "");
  const [w, setW] = useState(sheetW ? String(sheetW) : "");
  const [t, setT] = useState(thickness ? String(thickness) : "");
  const save = useMutation({
    mutationFn: (body: unknown) => api(`/items/${itemId}/sheet`, "PUT", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["item", itemId] }),
  });
  const okUnit = nestableUnit(uom);
  return (
    <div className="max-w-xl space-y-3 text-sm">
      <p className="text-muted">{tr("Give the full sheet size to nest parts on this material. Remnants keep their own size.")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label><span className="mb-1 block text-muted">{tr("Length, mm")}</span><Input type="number" min={0} step="any" className="w-28" value={l} onChange={(e) => setL(e.target.value)} /></label>
        <span className="pb-2 text-muted">×</span>
        <label><span className="mb-1 block text-muted">{tr("Width, mm")}</span><Input type="number" min={0} step="any" className="w-28" value={w} onChange={(e) => setW(e.target.value)} /></label>
        <label><span className="mb-1 block text-muted">{tr("Thickness, mm")}</span><Input type="number" min={0} step="any" className="w-24" value={t} onChange={(e) => setT(e.target.value)} /></label>
        <Button type="button" variant="primary" disabled={save.isPending} onClick={() => save.mutate({ sheetL: l ? Number(l) : null, sheetW: w ? Number(w) : null, thickness: t ? Number(t) : null })}>{tr("Save sheet size")}</Button>
        {save.isSuccess && <span className="pb-2 text-ok">{tr("Saved")}</span>}
      </div>
      <ErrorNote error={save.error} />
      {!okUnit && <p className="rounded-lg bg-warn-soft p-3">{tr("This material is counted in {unit}. To nest on it, count it in sheets or in an area (sheet, m², sq ft).", { unit: uom })}</p>}
    </div>
  );
}
