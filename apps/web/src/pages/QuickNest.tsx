/**
 * Quick nest: drop DXF files, type quantities and a sheet size, and get the sheets, the yield, a
 * DXF per sheet and a cut sheet to print. Works without a quote, order or job, and touches no
 * stock. The work in progress is kept in this browser.
 */
import { useQuery } from "@tanstack/react-query";
import { Download, FileUp, Printer, Trash2 } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import DxfParser from "dxf-parser";
import { DxfReadError, flatRect, MAX_DXF_BYTES, MAX_NEST_PIECES, nestParts, readFlat, type DrawingUnit, type FlatPattern } from "@ironline/shared";
import { api } from "../api.ts";
import { Button, Card, cx, DetailTitle, ErrorNote, Input, MetricCard, R, Select, Table, Td } from "../components/ui.tsx";
import { num } from "../format.ts";
import { tr, trn } from "../i18n/index.ts";
import { downloadNestDxf, groupSheets, printCutSheet } from "../nestFiles.ts";
import { FlatNotes, HUES, SheetView, sheetSize } from "./Nesting.tsx";

type Part = { id: string; name: string; qty: string; flat: FlatPattern; text?: string };
type Saved = { parts: Part[]; l: string; w: string; gap: string; margin: string };
const KEY = "ironline-quick-nest";
const SAMPLES = ["sample-cover", "sample-bracket", "sample-gusset"];
const EMPTY: Saved = { parts: [], l: "2500", w: "1250", gap: "5", margin: "10" };

const load = (org: string): Saved => {
  try {
    return { ...EMPTY, ...(JSON.parse(localStorage.getItem(`${KEY}-${org}`) ?? "{}") as Partial<Saved>) };
  } catch {
    return EMPTY;
  }
};

/** Why a DXF could not be read, in the user's language. */
function readError(name: string, e: unknown) {
  if (e instanceof DxfReadError && e.reason === "unsupported") return `${name}: ${tr("This DXF holds {types}, not cut lines. In CAD, export the flat pattern as lines and arcs.", { types: e.detail })}`;
  if (e instanceof DxfReadError) return `${name}: ${e.reason === "empty" ? tr("No lines, arcs or circles found in this DXF") : tr("This DXF is too complex to read")}`;
  return `${name}: ${tr("This DXF could not be read. Save it again from CAD as an ASCII DXF.")}`;
}

export function QuickNestPage({ org }: { org: string }) {
  const [sp] = useSearchParams();
  const [s, setS] = useState<Saved>(() => load(org));
  const [errors, setErrors] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const [rect, setRect] = useState({ w: "", h: "" });
  const input = useRef<HTMLInputElement>(null);
  const mats = useQuery({ queryKey: ["nest-candidates"], queryFn: () => api<{ materials: { id: string; partNumber: string; description: string; sheetL: number | null; sheetW: number | null; thickness: number | null }[] }>("/nests/candidates") });
  const sized = (mats.data?.materials ?? []).filter((m) => m.sheetL && m.sheetW);
  const [matId, setMatId] = useState(sp.get("itemId") ?? "");
  const mat = sized.find((m) => m.id === matId);
  useEffect(() => {
    if (mat) setS((p) => ({ ...p, l: String(mat.sheetL), w: String(mat.sheetW) }));
  }, [mat?.id]);
  useEffect(() => {
    try {
      localStorage.setItem(`${KEY}-${org}`, JSON.stringify(s));
    } catch {
      /* too big or private mode: the list just is not remembered */
    }
  }, [s, org]);

  const addTexts = (files: { name: string; text: string }[]) => {
    const parts: Part[] = [], bad: string[] = [];
    for (const f of files) {
      try {
        if (f.text.length > MAX_DXF_BYTES) throw new DxfReadError("too_complex");
        const flat = readFlat(DxfParser, f.text);
        if (!(flat.w >= 1 && flat.h >= 1)) throw new DxfReadError("empty");
        parts.push({ id: crypto.randomUUID?.() ?? String(Math.random()), name: f.name.replace(/\.dxf$/i, ""), qty: "1", flat, text: f.text.length < 300_000 ? f.text : undefined });
      } catch (e) {
        bad.push(readError(f.name, e));
      }
    }
    setErrors(bad);
    setS((p) => ({ ...p, parts: [...p.parts, ...parts] }));
  };
  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    const files = [...list], dxfs = files.filter((f) => /\.dxf$/i.test(f.name));
    addTexts(await Promise.all(dxfs.map(async (f) => ({ name: f.name, text: await f.text() }))));
    const other = files.filter((f) => !dxfs.includes(f));
    if (other.length) setErrors((e) => [...e, tr("Only DXF files can be nested: {files}", { files: other.map((f) => f.name).join(", ") })]);
  };
  const addSamples = async () => {
    const qty: Record<string, string> = { "sample-cover": "8", "sample-bracket": "30", "sample-gusset": "24" };
    const got = await Promise.all(SAMPLES.map(async (n) => ({ name: n, text: await (await fetch(`/sample-dxf/${n}.dxf`)).text() })));
    addTexts(got.map((g) => ({ ...g, name: `${g.name}.dxf` })));
    setS((p) => ({ ...p, parts: p.parts.map((x) => (qty[x.name] && x.qty === "1" ? { ...x, qty: qty[x.name]! } : x)) }));
  };
  const setPart = (id: string, patch: Partial<Part>) => setS((p) => ({ ...p, parts: p.parts.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));

  const live = useDeferredValue(s);
  const plan = useMemo(() => {
    const parts = live.parts.map((p) => ({ key: p.id, w: p.flat.w, h: p.flat.h, qty: Math.max(0, Math.floor(Number(p.qty) || 0)) })).filter((p) => p.qty > 0);
    const l = Number(live.l), w = Number(live.w);
    if (!parts.length || !(l > 0 && w > 0)) return null;
    const total = parts.reduce((a, p) => a + p.qty, 0);
    if (total > MAX_NEST_PIECES) return { error: tr("At most {max} parts in one nest: split them into several nests", { max: MAX_NEST_PIECES }) };
    const r = nestParts(parts, [{ key: "sheet", l: Math.max(l, w), w: Math.min(l, w), count: Infinity, remnant: false, lotId: null }], { gap: Math.max(0, Number(live.gap) || 0), margin: Math.max(0, Number(live.margin) || 0) });
    const net = live.parts.reduce((a, p) => a + p.flat.area * Math.max(0, Math.floor(Number(p.qty) || 0)) * (r.tooBig.includes(p.id) ? 0 : 1), 0);
    const used = r.sheets.reduce((a, x) => a + x.l * x.w - (x.offcut ? x.offcut.l * x.offcut.w : 0), 0);
    return { ...r, yieldPct: used ? (net / used) * 100 : 0, placed: r.sheets.reduce((a, x) => a + x.placements.length, 0), cut: live.parts.reduce((a, p) => a + p.flat.cut * (r.tooBig.includes(p.id) ? 0 : Math.max(0, Math.floor(Number(p.qty) || 0))), 0) };
  }, [live]);
  const ok = plan && !("error" in plan) ? plan : null;

  const colors = Object.fromEntries(s.parts.map((p, i) => [p.id, HUES[i % HUES.length]!]));
  const flats = Object.fromEntries(s.parts.map((p) => [p.id, p.flat]));
  const labels = Object.fromEntries(s.parts.map((p) => [p.id, p.name]));
  const tooBig = ok ? s.parts.filter((p) => ok.tooBig.includes(p.id)) : [];
  const ready = !!ok?.sheets.length && live === s && !tooBig.length;
  const sub = `${mat ? `${mat.partNumber} · ` : ""}${num(Number(s.l), 0)} × ${num(Number(s.w), 0)} mm`;

  return (
    <div className="space-y-5">
      <DetailTitle
        parent={{ to: "/nesting", label: tr("Nesting") }}
        title={tr("Quick nest")}
        sub={tr("Drop DXF files, give quantities and a sheet size, and download the nested sheets as DXF. No order or job needed; stock is not touched.")}
        actions={
          <>
            <Button disabled={!ready} onClick={() => printCutSheet({ title: tr("Quick nest"), sub, sheets: ok!.sheets, flats, labels, parts: Object.fromEntries(s.parts.map((p) => [p.id, { name: p.name }])) })}>
              <Printer className="h-4 w-4" /> {tr("Print cut sheet")}
            </Button>
            <Button variant="primary" disabled={!ready} onClick={() => downloadNestDxf("nest", ok!.sheets, flats, labels)}>
              <Download className="h-4 w-4" /> {tr("Download DXF")}
            </Button>
          </>
        }
      />
      {errors.map((e) => <ErrorNote key={e} error={new Error(e)} />)}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card
          title={tr("Parts")}
          actions={s.parts.length > 0 && (
            <div className="flex gap-2">
              <Button onClick={() => input.current?.click()}><FileUp className="h-4 w-4" /> {tr("Add DXF files")}</Button>
              <Button variant="ghost" onClick={() => (setS((p) => ({ ...p, parts: [] })), setErrors([]))}>{tr("Clear")}</Button>
            </div>
          )}
        >
          <input ref={input} type="file" multiple accept=".dxf" className="hidden" aria-label={tr("Add DXF files")} onChange={(e) => (void addFiles(e.target.files).then(() => input.current && (input.current.value = "")))} />
          <div onDragOver={(e) => (e.preventDefault(), setDrag(true))} onDragLeave={() => setDrag(false)} onDrop={(e) => (e.preventDefault(), setDrag(false), void addFiles(e.dataTransfer.files))} className={cx("rounded-xl", drag && "bg-accent-soft ring-2 ring-accent")}>
            {!s.parts.length ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-line px-4 py-10 text-center">
                <FileUp className="h-7 w-7 text-muted" />
                <div className="font-medium">{tr("Drop the parts' flat pattern DXF files here")}</div>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" onClick={() => input.current?.click()}>{tr("Choose DXF files")}</Button>
                  <Button onClick={() => void addSamples()}>{tr("Try with sample parts")}</Button>
                </div>
                <div className="text-xs text-muted">
                  {tr("Sample files to download:")}{" "}
                  {/* i18n-ignore: file names */}
                  {SAMPLES.map((n) => <a key={n} href={`/sample-dxf/${n}.dxf`} download className="mr-2 text-accent hover:underline">{`${n}.dxf`}</a>)}
                </div>
              </div>
            ) : (
              <Table head={["", tr("Part"), R(tr("Size, mm")), tr("Units"), R(tr("Quantity")), ""]}>
                {s.parts.map((p) => (
                  <tr key={p.id}>
                    <Td>
                      <svg viewBox={`${-p.flat.w * 0.04} ${-p.flat.h * 0.04} ${p.flat.w * 1.08} ${p.flat.h * 1.08}`} className="h-12 w-16" aria-hidden>
                        {p.flat.paths.map((d, i) => <path key={i} d={d} fill="none" stroke={colors[p.id]} vectorEffect="non-scaling-stroke" strokeWidth={1.3} />)}
                      </svg>
                    </Td>
                    <Td>
                      <Input className="min-w-32" aria-label={tr("Name")} value={p.name} onChange={(e) => setPart(p.id, { name: e.target.value })} />
                      <FlatNotes flat={p.flat} />
                      {ok?.tooBig.includes(p.id) && <div className="mt-1 text-xs text-bad">{tr("Does not fit on this sheet")}</div>}
                    </Td>
                    <Td right className="num whitespace-nowrap">{num(p.flat.w, 1)} × {num(p.flat.h, 1)}</Td>
                    <Td>
                      {p.text ? (
                        <Select aria-label={tr("Drawing units")} className="min-w-18" value={p.flat.units} onChange={(e) => setPart(p.id, { flat: readFlat(DxfParser, p.text!, e.target.value as DrawingUnit) })}>
                          {["mm", "cm", "in"].concat(["mm", "cm", "in"].includes(p.flat.units) ? [] : [p.flat.units]).map((u) => <option key={u} value={u}>{u}</option>)}
                        </Select>
                      ) : p.flat.units}
                    </Td>
                    <Td right><Input type="number" min={0} step={1} className="w-24 text-right" aria-label={tr("Quantity of {part}", { part: p.name })} value={p.qty} onChange={(e) => setPart(p.id, { qty: e.target.value })} /></Td>
                    <Td right><Button variant="ghost" aria-label={tr("Remove {part}", { part: p.name })} onClick={() => setS((x) => ({ ...x, parts: x.parts.filter((y) => y.id !== p.id) }))}><Trash2 className="h-4 w-4" /></Button></Td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">{tr("Or a rectangular blank")}</span>
            <Input type="number" min={1} className="w-28!" placeholder={tr("Length, mm")} aria-label={tr("Length, mm")} value={rect.w} onChange={(e) => setRect({ ...rect, w: e.target.value })} />
            <span className="text-muted">×</span>
            <Input type="number" min={1} className="w-28!" placeholder={tr("Width, mm")} aria-label={tr("Width, mm")} value={rect.h} onChange={(e) => setRect({ ...rect, h: e.target.value })} />
            <Button
              disabled={!(Number(rect.w) >= 1 && Number(rect.h) >= 1)}
              onClick={() => {
                const w = Number(rect.w), h = Number(rect.h);
                setS((p) => ({ ...p, parts: [...p.parts, { id: crypto.randomUUID?.() ?? String(Math.random()), name: `${w} × ${h}`, qty: "1", flat: flatRect(w, h) }] }));
                setRect({ w: "", h: "" });
              }}
            >
              {tr("Add")}
            </Button>
          </div>
        </Card>

        <Card title={tr("Sheet")}>
          <div className="space-y-3 text-sm">
            {sized.length > 0 && (
              <label className="block">
                <span className="mb-1 block text-muted">{tr("Sheet material")}</span>
                <Select value={mat ? matId : ""} onChange={(e) => setMatId(e.target.value)}>
                  <option value="">{tr("Type a size")}</option>
                  {sized.map((m) => <option key={m.id} value={m.id}>{m.partNumber} ({sheetSize(m.sheetL, m.sheetW, m.thickness)})</option>)}
                </Select>
              </label>
            )}
            <div className="grid grid-cols-2 gap-3">
              {([["l", tr("Length, mm")], ["w", tr("Width, mm")], ["gap", tr("Gap between parts, mm")], ["margin", tr("Edge margin, mm")]] as const).map(([k, text]) => (
                <label key={k}>
                  <span className="mb-1 block text-muted">{text}</span>
                  <Input type="number" min={0} step={k === "gap" ? 0.5 : 1} value={s[k]} onChange={(e) => (k === "l" || k === "w" ? setMatId("") : undefined, setS({ ...s, [k]: e.target.value }))} />
                </label>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted">{tr("Each part takes its bounding box plus the gap, turned 90° when that fits better. The DXF keeps the real outlines: layer CUT is to cut; SHEET, OFFCUT and LABEL are for information. Lead-ins and cutting order are set on the machine.")}</p>
          </div>
        </Card>
      </div>

      {plan && "error" in plan && <ErrorNote error={new Error(plan.error)} />}
      {tooBig.length > 0 && <ErrorNote error={new Error(tr("Too big for this sheet: {parts}. Use a bigger sheet or take them out.", { parts: tooBig.map((p) => p.name).join(", ") }))} />}
      {ok && ok.sheets.length > 0 && (
        <div className={cx("space-y-4 transition-opacity", live !== s && "opacity-60")}>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCard label={tr("Sheets")} value={ok.sheets.length} note={sub} />
            <MetricCard label={tr("Yield")} value={`${num(ok.yieldPct, 1)}%`} tone={ok.yieldPct < 60 ? "warn" : "ok"} note={tr("Part area ÷ sheet used")} />
            <MetricCard label={tr("Parts")} value={num(ok.placed, 0)} tone="line" note={trn(s.parts.length, "{n} drawing", "{n} drawings")} />
            {/* i18n-ignore: unit */}
            <MetricCard label={tr("Cut length")} value={`${num(ok.cut / 1000, 1)} m`} tone="line" />
          </div>
          {groupSheets(ok.sheets).map((g) => (
            <div key={g.first} className="rounded-xl bg-panel p-3 ring-1 ring-line/70">
              <div className="mb-2 flex flex-wrap items-center gap-3 text-[13px]">
                <span className="font-semibold">{tr("Sheet {n}", { n: g.first })}{g.count > 1 && ` × ${g.count}`}</span>
                <span className="text-muted">{trn(g.sheet.placements.length, "{n} part", "{n} parts")}</span>
              </div>
              <SheetView sheet={g.sheet} flats={flats} colors={colors} labels={labels} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
