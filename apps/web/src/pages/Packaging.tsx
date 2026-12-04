/**
 * Packaging. The library of containers, pallets and trucks lives inside the app; the packing
 * studio is full screen: settings on the left, a large 3D workspace in the middle and the ranked
 * options on the right. Every combination is counted and costed instantly in the browser; the
 * chosen one is saved as the part's packing spec, shown on its jobs, and printed as a report.
 */
import {
  bestCartons,
  BOARD_GRADES,
  bottomLoadKg,
  cartonStrengthN,
  compareOptions,
  DEFAULT_PACK_SETTINGS,
  rankOptions,
  returnableRoi,
  truckFill,
  type PackContainer,
  type PackOption,
  type PackPallet,
  type PackPart,
  type PackSettings,
  type PackVehicle,
} from "@ironline/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Award, BarChart3, Box, Boxes, Check, ChevronRight, Download, Eye, EyeOff, FileDown, FileText, Grid3x3, Maximize2, Palette, Pencil, Plus, Printer, Ruler, Shapes, SlidersHorizontal, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { api, ApiError, type Item, type ItemDetail, type PackAsset, type PackSpec } from "../api.ts";
import { FilePreview, fileUrl, type FileRow } from "../components/Files.tsx";
import { drawsRealParts, exportView, PackView3D, renderStills, type PackLook, type PackViewMode } from "../components/PackView3D.tsx";
import type { BufferGeometry } from "three";
import { Badge, Button, Card, cx, ErrorNote, Field, Input, Loading, Modal, R, Select, Table, Td, Textarea, ViewTabs } from "../components/ui.tsx";
import { money, num } from "../format.ts";
import { locale, tr, trJsx, trn } from "../i18n/index.ts";

const KIND_LABEL: Record<PackAsset["kind"], string> = { carton: "Carton", tote: "Tote", crate: "Crate", pallet: "Pallet", vehicle: "Truck or container" };
const METHODS: [PackSettings["method"], string, string][] = [
  ["layers", "Flat layers", "Parts lie in grid layers, turned whichever way fits most."],
  ["cells", "One per cell", "Each part in its own cell, with board dividers between them."],
  ["nest", "Nested stacks", "Parts that slide into each other, stacked in columns."],
];
const LIMIT_LABEL: Record<string, string> = { space: "space", weight: "weight", height: "height", strength: "box strength", floor: "floor space" };
/** Report section names for the picture colour buttons (translated where shown). */
const SECTION_COLOUR: Record<"part" | "box" | "pallet" | "truck", string> = { part: "part colour", box: "box colour", pallet: "pallet colour", truck: "truck colour" };
/** jsPDF's built-in fonts have no (narrow) no-break space, which French number formatting uses. */
const pdfText = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const cost4 = (n: number | null | undefined) => money(n, n != null && Math.abs(n) < 1 ? 4 : 2);

type Study = PackSettings & { containers: string[]; pallets: string[]; vehicles: string[]; winMin: number; winMax: number; annualParts: number; cycleDays: number };

const toContainer = (a: PackAsset): PackContainer => ({ id: a.id, kind: a.kind as PackContainer["kind"], name: `${a.code} · ${a.name}`, l: a.l, w: a.w, h: a.h, wall: a.wall, tare: a.tare, maxLoad: a.maxLoad, cost: a.cost, returnable: a.returnable, tripCost: a.tripCost, lifeTrips: a.lifeTrips, grade: a.grade });
const toPallet = (a: PackAsset): PackPallet => ({ id: a.id, name: `${a.code} · ${a.name}`, l: a.l, w: a.w, h: a.h, tare: a.tare, maxLoad: a.maxLoad, maxHeight: a.maxHeight || a.h + 1500, cost: a.cost, returnable: a.returnable, tripCost: a.tripCost, lifeTrips: a.lifeTrips });
/** A study starts with the largest trailer in the library; others can be ticked on. */
const defaultVehicle = (list: PackAsset[]) => {
  const v = list.filter((a) => a.kind === "vehicle").sort((a, b) => b.l * b.w - a.l * a.w)[0];
  return v ? [v.id] : [];
};
const toVehicle = (a: PackAsset): PackVehicle => ({ id: a.id, name: `${a.code} · ${a.name}`, l: a.l, w: a.w, h: a.h, payload: a.maxLoad });

/** Packaging inside the app: the library, and the way into the full-screen studio. */
export function PackagingPage() {
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{tr("Packaging")}</h1>
          <p className="text-sm text-muted">{tr("Your containers, pallets and trucks. Open the studio to work out how to pack a part.")}</p>
        </div>
        <Link to="/packaging/studio" className="ml-auto inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:brightness-110">
          <Boxes className="h-4 w-4" /> {tr("Open packing studio")}
        </Link>
      </div>
      <Library />
    </>
  );
}

// ── Packing studio (full screen) ────────────────────────────────────────────

type Side = "configure" | "results";
type Section = "part" | "pack" | "limits" | "ship" | "returnables" | "compare";

export function PackingStudio() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const itemId = params.get("item") ?? "";
  const assets = useQuery({ queryKey: ["pack-assets"], queryFn: () => api<PackAsset[]>("/pack-assets") });
  const parts = useQuery({ queryKey: ["items", "", ""], queryFn: () => api<Item[]>("/items") });
  const item = useQuery({ queryKey: ["item", itemId], queryFn: () => api<ItemDetail>(`/items/${itemId}`), enabled: !!itemId });
  const files = useQuery({ queryKey: ["files", "item", itemId], queryFn: () => api<FileRow[]>(`/files?entity=item&entityId=${itemId}`), enabled: !!itemId });

  const [part, setPart] = useState({ l: "", w: "", h: "", weight: "", upright: false, nestPitch: "" });
  const [study, setStudy] = useState<Study | null>(null);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [mode, setMode] = useState<PackViewMode>("box");
  const [explode, setExplode] = useState(0);
  const [dunnage, setDunnage] = useState(true);
  const [fitted, setFitted] = useState<PackOption[]>([]);
  const [measuring, setMeasuring] = useState<string | null>(null);
  const [side, setSide] = useState<Side>("configure");
  const [open, setOpen] = useState<Record<Section, boolean>>({ part: true, pack: true, limits: false, ship: false, returnables: false, compare: false });
  const [palletFilter, setPalletFilter] = useState<string | null>(null);
  const [report, setReport] = useState(false);
  const [colors, setColors] = useState({ part: "#3f7fe0", board: "#c7a06a", container: "#c9a36b" });
  const [realParts, setRealParts] = useState(true);
  const [partGeo, setPartGeo] = useState<{ id: string; geometry: BufferGeometry; triangles: number } | null>(null);
  const [geoNote, setGeoNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<null | "colors" | "download">(null);

  const active = useMemo(() => (assets.data ?? []).filter((a) => a.active), [assets.data]);

  // A study starts from the part's saved settings, or from sensible defaults — once per part,
  // so saving (which refetches the part) keeps the options and the selection.
  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!assets.data || (itemId && !item.data)) return;
    if (startedFor.current === itemId) return;
    startedFor.current = itemId;
    const saved = (item.data?.packSettings ?? null) as Partial<Study> | null;
    const ids = (kinds: PackAsset["kind"][]) => active.filter((a) => kinds.includes(a.kind)).map((a) => a.id);
    const keep = (list: unknown, fallback: string[]) => {
      const ok = Array.isArray(list) ? (list as string[]).filter((id) => active.some((a) => a.id === id)) : [];
      return ok.length ? ok : fallback;
    };
    setStudy({
      ...DEFAULT_PACK_SETTINGS,
      objective: "cost",
      ignoreWeight: false,
      winMin: 150,
      winMax: 600,
      annualParts: 20000,
      cycleDays: 10,
      ...(saved ?? {}),
      containers: keep(saved?.containers, ids(["carton", "tote", "crate"])),
      pallets: keep(saved?.pallets, ids(["pallet"])),
      vehicles: keep(saved?.vehicles, defaultVehicle(active)),
    } as Study);
    const d = item.data;
    setPart({
      l: d?.packL ? String(d.packL) : "",
      w: d?.packW ? String(d.packW) : "",
      h: d?.packH ? String(d.packH) : "",
      weight: d?.packWeight != null ? String(d.packWeight) : "",
      upright: !!d?.packUpright,
      nestPitch: d?.packNestPitch ? String(d.packNestPitch) : "",
    });
    setFitted([]);
    setSelKey(null);
    setPalletFilter(null);
    setSide("configure");
  }, [assets.data, item.data, itemId]); // eslint-disable-line react-hooks/exhaustive-deps

  const packPart: PackPart | null = useMemo(() => {
    const l = Number(part.l), w = Number(part.w), h = Number(part.h), weight = Number(part.weight);
    if (!(l > 0 && w > 0 && h > 0) || !(weight >= 0) || part.weight === "") return null;
    return { l, w, h, weight, upright: part.upright, nestPitch: Number(part.nestPitch) > 0 ? Number(part.nestPitch) : null };
  }, [part]);

  const allOptions = useMemo(() => {
    if (!study || !packPart) return [];
    const byId = new Map(active.map((a) => [a.id, a]));
    const pick = (ids: string[]) => ids.map((id) => byId.get(id)).filter((a): a is PackAsset => !!a);
    const ranked = rankOptions(packPart, pick(study.containers).map(toContainer), pick(study.pallets).map(toPallet), pick(study.vehicles).map(toVehicle), study);
    return [...ranked, ...fitted].sort(compareOptions(study));
  }, [study, packPart, active, fitted]);
  const options = palletFilter ? allOptions.filter((o) => o.pallet.id === palletFilter) : allOptions;

  // The fitted cartons were sized for the old inputs; clear them when the inputs change.
  useEffect(() => setFitted([]), [packPart, study?.method, study?.margin, study?.padThickness, study?.dividerThickness, study?.ignoreWeight]); // eslint-disable-line react-hooks/exhaustive-deps

  const keyOf = (o: PackOption) => `${o.container.id}|${o.pallet.id}|${o.vehicle.id}`;
  const sel = options.find((o) => keyOf(o) === selKey) ?? options[0] ?? null;

  const savePacking = useMutation({
    mutationFn: (withSpec: boolean) => {
      const o = sel!;
      const spec: PackSpec | undefined = withSpec
        ? {
            method: study!.method,
            container: { code: o.container.name.split(" · ")[0]!, name: o.container.name.split(" · ").slice(1).join(" · ") || o.container.name, kind: o.container.kind, l: o.container.l, w: o.container.w, h: o.container.h, grade: o.container.grade ?? null },
            perBox: o.box.count,
            layers: o.box.layers,
            perLayer: o.box.perLayer,
            vertical: o.box.vertical,
            boxGross: Math.round(o.boxGross * 1000) / 1000,
            pallet: { code: o.pallet.name.split(" · ")[0]!, name: o.pallet.name.split(" · ").slice(1).join(" · ") },
            boxesPerPallet: o.palletLoad.boxes,
            partsPerPallet: o.partsPerPallet,
            vehicle: { code: o.vehicle.name.split(" · ")[0]!, name: o.vehicle.name.split(" · ").slice(1).join(" · ") },
            palletsPerLoad: o.load.pallets,
            partsPerLoad: o.partsPerLoad,
            costPerPart: o.rankCost,
            packagingPerPart: Math.round((o.perPart.container + o.perPart.dunnage + o.perPart.pallet) * 10000) / 10000,
            freightPerPart: o.perPart.freight,
            savedAt: new Date().toISOString(),
          }
        : undefined;
      const { containers, pallets, vehicles, ...rest } = study!;
      const settings: Record<string, number | string | boolean | string[]> = {};
      for (const [k, v] of Object.entries({ ...rest, containers, pallets, vehicles })) if (v !== undefined) settings[k] = v as number | string | boolean | string[];
      return api(`/items/${itemId}/packing`, "PUT", {
        packL: Number(part.l) || null,
        packW: Number(part.w) || null,
        packH: Number(part.h) || null,
        packWeight: part.weight === "" ? null : Number(part.weight),
        packUpright: part.upright,
        packNestPitch: Number(part.nestPitch) > 0 ? Number(part.nestPitch) : null,
        packSettings: settings,
        ...(spec && { packSpec: spec }),
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["item", itemId] }),
  });

  const model = (files.data ?? []).find((f) => f.kind === "cad" || f.kind === "mesh");
  // The part's real shape, for drawing it inside the container (loaded once per model).
  useEffect(() => {
    if (!model || partGeo?.id === model.id) return;
    if (model.kind === "cad" && model.preview !== "ready") return;
    let alive = true;
    setGeoNote(tr("Loading the part's 3D model…"));
    import("../components/Viewer3D.tsx")
      .then(({ loadPartGeometry }) => loadPartGeometry(model.kind === "cad" ? `${fileUrl(model.id)}/preview` : fileUrl(model.id), model.fileName, model.kind === "cad"))
      .then((r) => alive && (setPartGeo({ id: model.id, geometry: r.geometry, triangles: r.triangles }), setGeoNote(null)))
      .catch((e: Error) => alive && setGeoNote(tr("3D model not drawn: {error}", { error: e.message })));
    return () => {
      alive = false;
    };
  }, [model?.id, model?.preview]); // eslint-disable-line react-hooks/exhaustive-deps
  const look: PackLook = useMemo(
    () => ({ partGeometry: realParts && partGeo && model && partGeo.id === model.id ? partGeo.geometry : null, part: colors.part, board: colors.board, container: colors.container }),
    [realParts, partGeo, model, colors],
  );
  const download = async (format: "stl" | "glb") => {
    if (!sel) return;
    setMenu(null);
    const blob = await exportView(sel, mode, look, format);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(item.data?.partNumber ?? "packing").replace(/[^\w.-]+/g, "_")}-${mode}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const measure = async () => {
    if (!model) return;
    setMeasuring(tr("Measuring the 3D model…"));
    try {
      const { measureModel } = await import("../components/Viewer3D.tsx");
      const prepared = model.kind === "cad" && model.preview === "ready";
      const m = await measureModel(prepared ? `${fileUrl(model.id)}/preview` : fileUrl(model.id), model.fileName, prepared);
      const r = (v: number) => String(Math.round(v * 10) / 10);
      setPart((p) => ({ ...p, l: r(m.dims[0]), w: r(m.dims[1]), h: r(m.dims[2]) }));
      setMeasuring(tr("Measured {file}: {l} × {w} × {h} mm. Check the units and which side is up.", { file: model.fileName, l: num(m.dims[0], 1), w: num(m.dims[1], 1), h: num(m.dims[2], 1) }));
    } catch (e) {
      setMeasuring((e as Error).message);
    }
  };

  const runFit = () => {
    if (!packPart || !study) return;
    const pallet = active.find((a) => a.id === (palletFilter ?? sel?.pallet.id ?? study.pallets[0]));
    const vehicle = active.find((a) => a.id === (sel?.vehicle.id ?? study.vehicles[0]));
    if (!pallet || !vehicle) return;
    const found = bestCartons(packPart, toPallet(pallet), toVehicle(vehicle), study, { min: study.winMin, max: study.winMax });
    setFitted(found);
    if (found[0]) setSelKey(keyOf(found[0]));
  };

  if (assets.error) return <div className="p-6"><ErrorNote error={assets.error} /></div>;
  if (assets.isLoading || parts.isLoading || (itemId && item.isLoading) || !study) return <div className="p-6"><Loading /></div>;
  const set = <K extends keyof Study>(k: K, v: Study[K]) => setStudy({ ...study, [k]: v });
  const toggle = (k: "containers" | "pallets" | "vehicles", id: string) => set(k, study[k].includes(id) ? study[k].filter((x) => x !== id) : [...study[k], id]);
  const oneWay = allOptions.find((o) => !o.container.returnable);
  const returnable = allOptions.find((o) => o.container.returnable);
  const spec = item.data?.packSpec;
  const sectionProps = (k: Section) => ({ open: open[k], onToggle: () => setOpen({ ...open, [k]: !open[k] }) });
  const selectedPallets = active.filter((a) => study.pallets.includes(a.id));
  const selectedVehicles = active.filter((a) => study.vehicles.includes(a.id));
  const medal = ["text-[#d4a514]", "text-[#9aa4ae]", "text-[#b87333]"];

  return (
    <div className="flex h-dvh flex-col bg-bg text-ink">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <Link to="/packaging" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted hover:bg-panel-2 hover:text-ink" title={tr("Back to Ironline")}>
          {/* i18n-ignore: product name */}
          <ArrowLeft className="h-4 w-4" /> Ironline
        </Link>
        <div className="h-6 w-px bg-line" />
        <Boxes className="h-5 w-5 text-accent" />
        <span className="hidden font-semibold sm:inline">{tr("Packing studio")}</span>
        <select aria-label={tr("Part")} value={itemId} onChange={(e) => setParams(e.target.value ? { item: e.target.value } : {})} className="ml-2 max-w-[260px] truncate rounded-lg bg-panel-2 px-2.5 py-1.5 text-sm ring-1 ring-line">
          <option value="">{tr("Part typed by size")}</option>
          {(parts.data ?? []).filter((p) => p.type !== "service").map((p) => (
            <option key={p.id} value={p.id}>{p.partNumber} · {p.description}</option>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-2">
          <Segmented value={study.objective ?? "cost"} onChange={(v) => set("objective", v)} options={[["cost", tr("Lowest cost")], ["loadout", tr("Most per truck")]]} label={tr("Rank options by")} />
          <Segmented value={study.ignoreWeight ? "ignore" : "use"} onChange={(v) => set("ignoreWeight", v === "ignore")} options={[["use", tr("Weight limits on")], ["ignore", tr("Ignore weight")]]} label={tr("Weight limits")} />
          <Link to="/packaging" className="hidden rounded-lg px-2.5 py-1.5 text-sm text-muted hover:bg-panel-2 hover:text-ink md:inline">{tr("Library")}</Link>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[340px_minmax(0,1fr)_340px] lg:overflow-hidden xl:grid-cols-[370px_minmax(0,1fr)_370px]">
        {/* Left: configure or read the results */}
        <aside className="flex min-h-0 flex-col border-r border-line bg-panel max-lg:min-h-[75dvh]">
          <div className="grid shrink-0 grid-cols-2 gap-1 p-2">
            {(["configure", "results"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={side === k} onClick={() => setSide(k)} className={cx("flex items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium", side === k ? "bg-accent text-accent-ink" : "bg-panel-2 text-muted hover:text-ink")}>
                {k === "configure" ? <SlidersHorizontal className="h-4 w-4" /> : <BarChart3 className="h-4 w-4" />}
                {k === "configure" ? tr("Configure") : tr("Results")}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-3">
            {side === "configure" ? (
              <>
                {!packPart && <p className="mx-1 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">{tr("Enter the part's length, width, height and weight to see packing options.")}</p>}
                <Fold title={tr("Part")} {...sectionProps("part")}>
                  {itemId && model && <Button onClick={measure} className="w-full"><Ruler className="h-4 w-4" /> {tr("Measure from the 3D model")}</Button>}
                  {measuring && <p className="text-xs text-muted">{measuring}</p>}
                  <div className="grid grid-cols-3 gap-2">
                    <Num label={tr("Length mm")} value={part.l} onChange={(v) => setPart({ ...part, l: v })} />
                    <Num label={tr("Width mm")} value={part.w} onChange={(v) => setPart({ ...part, w: v })} />
                    <Num label={tr("Height mm")} value={part.h} onChange={(v) => setPart({ ...part, h: v })} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Num label={tr("Weight kg")} value={part.weight} onChange={(v) => setPart({ ...part, weight: v })} step="0.001" />
                    <Num label={tr("Nest step mm")} value={part.nestPitch} onChange={(v) => setPart({ ...part, nestPitch: v })} hint={tr("Nested stacks only")} />
                  </div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={part.upright} onChange={(e) => setPart({ ...part, upright: e.target.checked })} /> {tr("This side up (height stays vertical)")}</label>
                  {spec && <p className="flex gap-2 rounded-lg bg-ok-soft px-3 py-2 text-xs"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" /><span>{trJsx("Saved for this part: {box}, {perPallet} per pallet, {cost} a part.", { box: <b>{tr("{n} per {code}", { n: spec.perBox, code: spec.container.code })}</b>, perPallet: spec.boxesPerPallet, cost: cost4(spec.costPerPart) })}</span></p>}
                </Fold>
                <Fold title={tr("Packing")} {...sectionProps("pack")}>
                  <div className="space-y-1.5">
                    {METHODS.map(([k, l, d]) => (
                      <label key={k} className={cx("flex cursor-pointer gap-2 rounded-lg px-3 py-2 ring-1", study.method === k ? "bg-accent-soft ring-accent" : "ring-line hover:bg-panel-2")}>
                        <input type="radio" name="method" checked={study.method === k} onChange={() => set("method", k)} className="mt-1" />
                        <span><span className="text-sm font-medium">{tr(l)}</span><span className="block text-xs text-muted">{tr(d)}</span></span>
                      </label>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Num label={tr("Clearance mm")} value={String(study.margin)} onChange={(v) => set("margin", Number(v) || 0)} hint={tr("Around each part")} />
                    {study.method === "cells" ? (
                      <Num label={tr("Divider mm")} value={String(study.dividerThickness)} onChange={(v) => set("dividerThickness", Number(v) || 0)} hint={tr("Board between cells")} />
                    ) : (
                      <Num label={tr("Layer pad mm")} value={String(study.padThickness)} onChange={(v) => set("padThickness", Number(v) || 0)} hint={tr("0 = no pads")} />
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Num label={tr("Pad board per m²")} value={String(study.padCostPerM2)} onChange={(v) => set("padCostPerM2", Number(v) || 0)} />
                    <Num label={tr("Divider board per m²")} value={String(study.dividerCostPerM2)} onChange={(v) => set("dividerCostPerM2", Number(v) || 0)} />
                  </div>
                </Fold>
                <Fold title={tr("Limits")} {...sectionProps("limits")}>
                  <div className="grid grid-cols-2 gap-2">
                    <Num label={tr("Lift limit kg")} value={String(study.boxWeightCap)} onChange={(v) => set("boxWeightCap", Number(v) || 0)} hint={tr("Cartons and totes; 0 = none")} />
                    <Num label={tr("Stack safety ×")} value={String(study.safetyFactor)} onChange={(v) => set("safetyFactor", Number(v) || 1)} hint={tr("Carton strength")} />
                  </div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!study.ignoreWeight} onChange={(e) => set("ignoreWeight", e.target.checked)} /> {tr("Ignore all weight limits")}</label>
                </Fold>
                <Fold title={tr("Shipping")} {...sectionProps("ship")}>
                  <Num label={tr("Parts in this shipment")} value={String(study.shipQty)} onChange={(v) => set("shipQty", Math.max(0, Math.floor(Number(v) || 0)))} hint={tr("0 = cost a full truck")} />
                  <Field label={tr("Freight priced")}>
                    <Select value={study.freightMode} onChange={(e) => set("freightMode", e.target.value as Study["freightMode"])}>
                      <option value="pallet">{tr("Per pallet (part loads)")}</option>
                      <option value="load">{tr("Per truck (full loads)")}</option>
                    </Select>
                  </Field>
                  {study.freightMode === "pallet" ? (
                    <Num label={tr("Price per pallet")} value={String(study.freightPerPallet)} onChange={(v) => set("freightPerPallet", Number(v) || 0)} />
                  ) : (
                    <div className="grid grid-cols-3 gap-2">
                      <Num label={tr("Fixed")} value={String(study.freightFixed)} onChange={(v) => set("freightFixed", Number(v) || 0)} />
                      <Num label={tr("Per km")} value={String(study.freightPerKm)} onChange={(v) => set("freightPerKm", Number(v) || 0)} />
                      <Num label="km" /* i18n-ignore: unit */ value={String(study.distanceKm)} onChange={(v) => set("distanceKm", Number(v) || 0)} />
                    </div>
                  )}
                  <Num label={tr("Wrap per pallet")} value={String(study.wrapCostPerPallet)} onChange={(v) => set("wrapCostPerPallet", Number(v) || 0)} />
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={study.stackPallets} onChange={(e) => set("stackPallets", e.target.checked)} /> {tr("Pallets may be stacked in the truck")}</label>
                </Fold>
                <Fold title={tr("Returnables")} {...sectionProps("returnables")}>
                  {oneWay && returnable ? (
                    <Roi oneWay={oneWay} returnable={returnable} annualParts={study.annualParts} cycleDays={study.cycleDays} onAnnual={(v) => set("annualParts", v)} onCycle={(v) => set("cycleDays", v)} />
                  ) : (
                    <p className="text-sm text-muted">{tr("Tick at least one returnable tote and one one-way container under Containers to compare them.")}</p>
                  )}
                </Fold>
                <Fold title={tr("Containers, pallets and trucks")} {...sectionProps("compare")}>
                  {(["containers", "pallets", "vehicles"] as const).map((k) => {
                    const kinds: PackAsset["kind"][] = k === "containers" ? ["carton", "tote", "crate"] : k === "pallets" ? ["pallet"] : ["vehicle"];
                    const list = active.filter((a) => kinds.includes(a.kind));
                    return (
                      <fieldset key={k}>
                        <legend className="mb-1 flex w-full items-center justify-between text-xs font-medium text-muted">
                          <span>{k === "containers" ? tr("Containers") : k === "pallets" ? tr("Pallets") : tr("Trucks and containers")}</span>
                          <span className="space-x-2">
                            <button type="button" className="hover:text-accent" onClick={() => set(k, list.map((a) => a.id))}>{tr("All")}</button>
                            <button type="button" className="hover:text-accent" onClick={() => set(k, [])}>{tr("None")}</button>
                          </span>
                        </legend>
                        {list.map((a) => (
                          <label key={a.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-panel-2">
                            <input type="checkbox" checked={study[k].includes(a.id)} onChange={() => toggle(k, a.id)} />
                            <span className="num min-w-0 flex-1 truncate" title={a.name}>{a.code} <span className="text-muted">{a.name}</span></span>
                            {a.returnable && <Badge tone="ok">{tr("Returnable")}</Badge>}
                          </label>
                        ))}
                      </fieldset>
                    );
                  })}
                  <div className="rounded-lg bg-panel-2 p-2.5 text-xs text-muted">
                    {trJsx("Made-to-size cartons: sides from {min} to {max} mm", {
                      min: <input aria-label={tr("Smallest carton side, mm")} type="number" min={50} value={study.winMin} onChange={(e) => set("winMin", Number(e.target.value) || 0)} className="num mx-1 w-16 rounded-md bg-panel px-1.5 py-0.5 ring-1 ring-line" />,
                      max: <input aria-label={tr("Largest carton side, mm")} type="number" min={100} value={study.winMax} onChange={(e) => set("winMax", Number(e.target.value) || 0)} className="num mx-1 w-16 rounded-md bg-panel px-1.5 py-0.5 ring-1 ring-line" />,
                    })}
                  </div>
                  <Link to="/packaging" className="block text-sm text-accent hover:underline">{tr("Edit the library")}</Link>
                </Fold>
              </>
            ) : sel ? (
              <Results o={sel} study={study} part={packPart!} itemName={item.data ? `${item.data.partNumber} · ${item.data.description}` : tr("Part typed by size")} onReport={() => setReport(true)} onUse={itemId ? () => savePacking.mutate(true) : undefined} saving={savePacking.isPending} saved={savePacking.isSuccess} error={savePacking.error} />
            ) : (
              <p className="px-2 py-8 text-center text-sm text-muted">{tr("No option yet. Fill in the part under Configure.")}</p>
            )}
          </div>
        </aside>

        {/* Centre: the big 3D workspace */}
        <section className="relative min-h-[420px] overflow-hidden bg-gradient-to-b from-panel-2 to-bg lg:min-h-0">
          {sel ? (
            <div data-packview className="absolute inset-0">
              <PackView3D option={sel} mode={mode} explode={explode} dunnage={dunnage} look={look} className="h-full w-full" />
            </div>
          ) : itemId && model && !packPart ? (
            <div className="absolute inset-0"><FilePreview file={model} immersive /></div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
              <Boxes className="h-12 w-12 text-accent" />
              <p className="max-w-sm text-sm">{packPart ? tr("Nothing in the selection fits this part. Turn on larger containers under Containers, pallets and trucks.") : tr("Choose a part at the top and enter its size and weight. The best way to pack it appears here in 3D.")}</p>
            </div>
          )}
          {sel && (
            <>
              <div className="pointer-events-none absolute left-4 top-3 max-w-[70%]">
                <div className="truncate text-base font-semibold">{sel.container.name}</div>
                <div className="num text-sm text-muted">
                  {mode === "box" && tr("Outside {l} × {w} × {h} mm · {n} parts · fill {fill}%", { l: num(sel.outer.l, 0), w: num(sel.outer.w, 0), h: num(sel.outer.h, 0), n: sel.box.count, fill: num(sel.box.fill * 100, 0) })}
                  {mode === "pallet" && tr("{pallet} · {n} containers · {l} × {w} × {h} mm", { pallet: sel.pallet.name, n: sel.palletLoad.boxes, l: num(sel.pallet.l, 0), w: num(sel.pallet.w, 0), h: num(sel.palletLoad.height, 0) })}
                  {mode === "truck" && tr("{truck} · {pallets} pallets · {parts} parts · {fill}% of the space", { truck: sel.vehicle.name, pallets: sel.load.pallets, parts: num(sel.partsPerLoad, 0), fill: num(truckFill(sel) * 100, 0) })}
                </div>
                {geoNote && <div className="text-xs text-muted">{geoNote}</div>}
                {mode === "box" && realParts && look.partGeometry && !drawsRealParts(sel, look) && <div className="text-xs text-warn">{tr("Too many parts to draw their real shape here; shown as blocks.")}</div>}
              </div>
              <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2">
                <div className="pointer-events-auto flex flex-wrap items-end gap-2">
                <div className="flex overflow-hidden rounded-lg bg-panel shadow-panel ring-1 ring-line" role="tablist" aria-label={tr("View")}>
                  {(["box", "pallet", "truck"] as const).map((k) => (
                    <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={cx("px-4 py-2 text-sm font-medium", mode === k ? "bg-accent text-accent-ink" : "hover:bg-panel-2")}>
                      {k === "box" ? tr("Box") : k === "pallet" ? tr("Pallet") : tr("Truck")}
                    </button>
                  ))}
                </div>
                {mode === "box" && (
                  <button type="button" aria-pressed={dunnage} onClick={() => setDunnage(!dunnage)} className="inline-flex items-center gap-1.5 rounded-lg bg-panel px-3 py-2 text-sm shadow-panel ring-1 ring-line hover:bg-panel-2">
                    {dunnage ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />} {dunnage ? tr("Hide dividers") : tr("Show dividers")}
                  </button>
                )}
                {mode !== "truck" && (
                  <label className="flex items-center gap-2 rounded-lg bg-panel px-3 py-2 text-sm shadow-panel ring-1 ring-line">
                    {tr("Spread")}
                    <input type="range" min={0} max={1} step={0.05} value={explode} onChange={(e) => setExplode(Number(e.target.value))} />
                  </label>
                )}
                {mode === "box" && model && (
                  <button type="button" aria-pressed={realParts} onClick={() => setRealParts(!realParts)} title={realParts ? tr("Show parts as blocks") : tr("Show the real part shape")} className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm shadow-panel ring-1 ring-line", realParts ? "bg-accent-soft text-accent" : "bg-panel hover:bg-panel-2")}>
                    <Shapes className="h-4 w-4" /> {realParts ? tr("Real part") : tr("Blocks")}
                  </button>
                )}
                <div className="relative">
                  <button type="button" aria-expanded={menu === "colors"} onClick={() => setMenu(menu === "colors" ? null : "colors")} className="inline-flex items-center gap-1.5 rounded-lg bg-panel px-3 py-2 text-sm shadow-panel ring-1 ring-line hover:bg-panel-2" title={tr("Colours")}>
                    <Palette className="h-4 w-4" /> {tr("Colours")}
                  </button>
                  {menu === "colors" && (
                    <div className="absolute bottom-full left-0 mb-2 w-56 space-y-2 rounded-lg bg-panel p-3 shadow-panel ring-1 ring-line">
                      {([["part", "Part"], ["board", "Dividers and pads"], ["container", "Container"]] as const).map(([k, l]) => (
                        <label key={k} className="flex items-center justify-between gap-2 text-sm">
                          {tr(l)}
                          <input type="color" value={colors[k]} onChange={(e) => setColors({ ...colors, [k]: e.target.value })} className="h-7 w-10 cursor-pointer rounded border-0 bg-transparent" />
                        </label>
                      ))}
                      <button type="button" className="text-xs text-accent hover:underline" onClick={() => setColors({ part: "#3f7fe0", board: "#c7a06a", container: "#c9a36b" })}>{tr("Reset colours")}</button>
                    </div>
                  )}
                </div>
                <div className="relative">
                  <button type="button" aria-expanded={menu === "download"} onClick={() => setMenu(menu === "download" ? null : "download")} className="inline-flex items-center gap-1.5 rounded-lg bg-panel px-3 py-2 text-sm shadow-panel ring-1 ring-line hover:bg-panel-2" title={tr("Download 3D")}>
                    <Download className="h-4 w-4" /> 3D
                  </button>
                  {menu === "download" && (
                    <div className="absolute bottom-full left-0 mb-2 w-60 rounded-lg bg-panel p-1 text-sm shadow-panel ring-1 ring-line">
                      {model && <a href={fileUrl(model.id, true)} onClick={() => setMenu(null)} className="block rounded-md px-3 py-2 hover:bg-panel-2">{tr("Part model ({format})", { format: model.fileName.split(".").pop()?.toUpperCase() })}</a>}
                      <button type="button" onClick={() => download("stl")} className="block w-full rounded-md px-3 py-2 text-left hover:bg-panel-2">{mode === "box" ? tr("This box as STL") : mode === "pallet" ? tr("This pallet as STL") : tr("This truck as STL")}</button>
                      <button type="button" onClick={() => download("glb")} className="block w-full rounded-md px-3 py-2 text-left hover:bg-panel-2">{mode === "box" ? tr("This box as GLB (with colours)") : mode === "pallet" ? tr("This pallet as GLB (with colours)") : tr("This truck as GLB (with colours)")}</button>
                    </div>
                  )}
                </div>
                </div>
                <div className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-right text-accent-ink shadow-panel">
                  <div className="text-[11px] opacity-85">{tr("Cost per part")}</div>
                  <div className="num text-lg font-semibold leading-tight">{cost4(sel.rankCost)}</div>
                </div>
              </div>

            </>
          )}
        </section>

        {/* Right: options, pallets and truck */}
        <aside className="flex min-h-0 flex-col border-l border-line bg-panel max-lg:min-h-[85dvh]">
          <div className="shrink-0 space-y-2 border-b border-line p-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-semibold">{tr("Packaging options")}</h2>
              <span className="text-xs text-muted">{options.length} · {study.objective === "loadout" ? tr("most per truck first") : tr("cheapest first")}</span>
            </div>
            <Button onClick={runFit} disabled={!packPart || !study.pallets.length || !study.vehicles.length} className="w-full"><Sparkles className="h-4 w-4" /> {tr("Find best carton size")}</Button>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto" aria-label={tr("Packing options")}>
            {options.slice(0, 100).map((o, i) => {
              const k = keyOf(o);
              const on = sel && keyOf(sel) === k;
              return (
                <li key={k} className="border-b border-line">
                  <button type="button" aria-pressed={!!on} onClick={() => setSelKey(k)} className={cx("w-full px-3 py-2 text-left", on ? "bg-accent-soft" : "hover:bg-panel-2")}>
                    <div className="flex items-center gap-1.5">
                      <span className={cx("min-w-0 flex-1 truncate text-sm font-semibold", on ? "text-accent" : "")} title={o.container.name}>{o.container.name.split(" · ")[0]}</span>
                      {o.container.id.startsWith("fit-") && <Badge tone="accent">{tr("Made to size")}</Badge>}
                      {o.container.returnable && <Badge tone="ok">{tr("Returnable")}</Badge>}
                      {i < 3 && <Award className={cx("h-4 w-4 shrink-0", medal[i])} aria-label={[tr("Best"), tr("Second"), tr("Third")][i]} />}
                    </div>
                    <dl className="num mt-1 grid grid-cols-[1fr_auto] gap-x-3 text-xs">{/* i18n-ignore: mm is a unit */}
                      <dt className="text-muted">{tr("Outside size")}</dt><dd className="text-right">{num(o.outer.l, 0)} × {num(o.outer.w, 0)} × {num(o.outer.h, 0)} mm</dd>
                      <dt className="text-muted">{tr("Cost per part")}</dt><dd className="text-right font-semibold">{cost4(o.rankCost)}</dd>
                      <dt className="text-muted">{tr("Per container (per truck)")}</dt><dd className="text-right">{num(o.box.count, 0)} ({num(o.partsPerLoad, 0)})</dd>
                      <dt className="text-muted">{tr("Pallet")}</dt><dd className="text-right">{o.pallet.name.split(" · ")[0]}</dd>
                    </dl>
                  </button>
                </li>
              );
            })}
            {!options.length && <li className="px-3 py-8 text-center text-sm text-muted">{packPart ? tr("Nothing fits. Turn on more containers.") : tr("Enter the part size to see options.")}</li>}
          </ul>
          <div className="shrink-0 border-t border-line">
            <div className="flex items-center justify-between px-3 pt-2 text-xs font-medium text-muted">
              <span>{tr("Pallets")}</span>
              {palletFilter && <button type="button" className="text-accent hover:underline" onClick={() => setPalletFilter(null)}>{tr("Show all")}</button>}
            </div>
            <ul className="max-h-32 overflow-y-auto px-1.5 py-1">
              {selectedPallets.map((p) => (
                <li key={p.id}>
                  <button type="button" aria-pressed={palletFilter === p.id} onClick={() => setPalletFilter(palletFilter === p.id ? null : p.id)} className={cx("flex w-full justify-between rounded-md px-1.5 py-1 text-sm", palletFilter === p.id ? "bg-accent-soft text-accent" : "hover:bg-panel-2")}>
                    <span className="truncate">{p.name}</span>
                    <span className="num shrink-0 text-xs text-muted">{num(p.l, 0)} × {num(p.w, 0)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="border-t border-line px-3 py-2 text-sm">
              {selectedVehicles.map((v) => (
                <div key={v.id} className="flex justify-between gap-2">
                  <span className="truncate">{v.name}</span>
                  <span className="num shrink-0 text-xs text-muted">{num(v.l / 1000, 1)} × {num(v.w / 1000, 2)} × {num(v.h / 1000, 2)} m</span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
      {report && sel && <ReportModal o={sel} item={item.data ?? null} part={packPart!} study={study} look={look} onClose={() => setReport(false)} />}
    </div>
  );
}

/** Two-choice switch in the top bar. */
function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="hidden overflow-hidden rounded-lg ring-1 ring-line md:flex">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={cx("px-3 py-1.5 text-xs font-medium", value === v ? "bg-accent text-accent-ink" : "bg-panel text-muted hover:text-ink")}>
          {l}
        </button>
      ))}
    </div>
  );
}

/** A folding section of the left panel. */
function Fold({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="rounded-lg ring-1 ring-line">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-semibold hover:bg-panel-2">
        <ChevronRight className={cx("h-4 w-4 text-muted transition-transform", open && "rotate-90")} /> {title}
      </button>
      {open && <div className="space-y-3 border-t border-line p-3">{children}</div>}
    </section>
  );
}

/** Results for the selected option: container, pallet, truck and cost. */
function Results({ o, study, part, itemName, onReport, onUse, saving, saved, error }: { o: PackOption; study: Study; part: PackPart; itemName: string; onReport: () => void; onUse?: () => void; saving: boolean; saved: boolean; error: unknown }) {
  const grade = BOARD_GRADES.find((g) => g.key === o.container.grade);
  const strengthKg = grade ? cartonStrengthN(o.outer, grade) / 9.81 : null;
  const Row = ({ k, v }: { k: string; v: ReactNode }) => (
    <div className="flex justify-between gap-3 border-b border-line/60 py-1 text-sm last:border-0">
      <dt className="text-muted">{k}</dt>
      <dd className="num text-right">{v}</dd>
    </div>
  );
  const mm = (d: { l: number; w: number; h: number }) => `${num(d.l, 0)} × ${num(d.w, 0)} × ${num(d.h, 0)} mm`;
  return (
    <div className="space-y-3 px-1">
      <div>
        <div className="truncate text-xs text-muted">{itemName}</div>
        <div className="text-lg font-semibold leading-snug">{o.container.name.split(" · ")[0]}</div>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button onClick={onReport}><FileText className="h-4 w-4" /> {tr("Report")}</Button>
        {onUse ? <Button variant="primary" onClick={onUse} disabled={saving}><Check className="h-4 w-4" /> {saved ? tr("Saved") : tr("Use for part")}</Button> : <span />}
      </div>
      <ErrorNote error={error} />
      <div className="rounded-lg bg-accent-soft px-3 py-2">
        <div className="text-xs text-muted">{o.shipment ? tr("Cost per part, shipping {n}", { n: num(o.shipment.qty, 0) }) : tr("Cost per part, full truck")}</div>
        <div className="num text-2xl font-semibold">{cost4(o.rankCost)}</div>
      </div>
      <h3 className="pt-1 text-sm font-semibold">{tr("Container")}</h3>
      <dl>
        <Row k={tr("Outside size")} v={mm(o.outer)} />
        <Row k={tr("Inside")} v={mm(o.container)} />
        {grade && <Row k={tr("Board")} v={tr(grade.label)} />}
        {grade && <Row k={tr("Crush strength")} v={`${num(strengthKg, 0)} kg`} />}
        <Row k={tr("Empty weight")} v={`${num(o.container.tare, 2)} kg`} />
        {o.container.maxLoad > 0 && <Row k={tr("Capacity")} v={`${num(o.container.maxLoad, 0)} kg`} />}
        <Row k={tr("Price")} v={o.container.returnable ? tr("{price} ({trip} a trip)", { price: money(o.container.cost), trip: money(o.container.tripCost) }) : money(o.container.cost)} />
        <Row k={tr("Parts")} v={`${o.box.count} (${o.box.perLayer} × ${o.box.layers}${o.box.perStack > 1 ? ` × ${o.box.perStack}` : ""})`} />
        <Row k={tr("Turned")} v={o.box.vertical === "h" ? tr("Standing on its base") : o.box.vertical === "w" ? tr("On its side") : tr("On its end")} />
        <Row k={tr("Fill")} v={`${num(o.box.fill * 100, 1)}%`} />
        <Row k={tr("Parts weight")} v={`${num(o.box.count * part.weight, 2)} kg`} />
        <Row k={tr("Weight full")} v={`${num(o.boxGross, 2)} kg`} />
        <Row k={tr("Load on the bottom one")} v={`${num(bottomLoadKg(o), 1)} kg`} />
      </dl>
      <h3 className="pt-1 text-sm font-semibold">{tr("Pallet")}</h3>
      <dl>
        <Row k={tr("Pallet")} v={o.pallet.name} />
        <Row k={tr("Containers a layer")} v={o.palletLoad.perLayer} />
        <Row k={tr("Layers")} v={o.palletLoad.layers} />
        <Row k={tr("Containers")} v={o.palletLoad.boxes} />
        <Row k={tr("Parts")} v={num(o.partsPerPallet, 0)} />
        <Row k={tr("Load size")} v={`${num(o.pallet.l, 0)} × ${num(o.pallet.w, 0)} × ${num(o.palletLoad.height, 0)} mm`} />
        <Row k={tr("Weight loaded")} v={`${num(o.palletLoad.gross, 0)} kg`} />
        <Row k={tr("Limited by")} v={tr(LIMIT_LABEL[o.palletLoad.limitedBy] ?? o.palletLoad.limitedBy)} />
      </dl>
      <h3 className="pt-1 text-sm font-semibold">{tr("Truck")}</h3>
      <dl>
        <Row k={tr("Truck")} v={o.vehicle.name} />
        <Row k={tr("Inside")} v={mm(o.vehicle)} />
        <Row k={tr("Pallets")} v={o.load.tiers > 1 ? tr("{n} ({floor} on the floor × {tiers})", { n: o.load.pallets, floor: o.load.perFloor, tiers: o.load.tiers }) : tr("{n} ({floor} on the floor)", { n: o.load.pallets, floor: o.load.perFloor })} />
        <Row k={tr("Containers")} v={num(o.palletLoad.boxes * o.load.pallets, 0)} />
        <Row k={tr("Parts")} v={num(o.partsPerLoad, 0)} />
        <Row k={tr("Space used")} v={`${num(truckFill(o) * 100, 0)}%`} />
        <Row k={tr("Cargo weight")} v={`${num(o.palletLoad.gross * o.load.pallets, 0)} kg`} />
      </dl>
      <h3 className="pt-1 text-sm font-semibold">{tr("Cost per part on a full truck")}</h3>
      <dl>
        <Row k={o.container.returnable ? tr("Container trips and wear") : tr("Container")} v={cost4(o.perPart.container)} />
        <Row k={tr("Pads and dividers")} v={cost4(o.perPart.dunnage)} />
        <Row k={tr("Pallet and wrap")} v={cost4(o.perPart.pallet)} />
        <Row k={tr("Freight")} v={cost4(o.perPart.freight)} />
        <Row k={tr("Total")} v={<b>{cost4(o.perPart.total)}</b>} />
      </dl>
      <h3 className="pt-1 text-sm font-semibold">{tr("Packing instruction")}</h3>
      <p className="text-sm text-muted">{instruction(o, study.method)}</p>
    </div>
  );
}

function instruction(o: PackOption, method: PackSettings["method"]) {
  const turn = o.box.vertical === "h" ? tr("standing on its base") : o.box.vertical === "w" ? tr("on its side") : tr("on its end");
  const how =
    method === "cells"
      ? tr("one part per cell, {n} cells", { n: o.box.perLayer })
      : method === "nest"
        ? tr("{n} stacks of {per} nested parts", { n: o.box.perLayer, per: o.box.perStack })
        : o.box.pads
          ? trn(o.box.layers, "{per} a layer, {n} layer with a pad between layers", "{per} a layer, {n} layers with a pad between layers", { per: o.box.perLayer })
          : trn(o.box.layers, "{per} a layer, {n} layer", "{per} a layer, {n} layers", { per: o.box.perLayer });
  return tr("Pack {count} parts {turn} in {container} ({how}), about {kg} kg full. Put {boxes} on a {pallet} pallet, {perLayer} a layer, {height} mm tall.", {
    count: o.box.count,
    turn,
    container: o.container.name.split(" · ")[0],
    how,
    kg: num(o.boxGross, 1),
    boxes: o.palletLoad.boxes,
    pallet: o.pallet.name.split(" · ")[0],
    perLayer: o.palletLoad.perLayer,
    height: num(o.palletLoad.height, 0),
  });
}

function Roi({ oneWay, returnable, annualParts, cycleDays, onAnnual, onCycle }: { oneWay: PackOption; returnable: PackOption; annualParts: number; cycleDays: number; onAnnual: (v: number) => void; onCycle: (v: number) => void }) {
  const r = returnableRoi({
    annualParts,
    partsPerContainer: returnable.box.count,
    containerPrice: returnable.container.cost,
    cycleDays,
    oneWayPerPart: oneWay.perPart.total,
    returnablePerPart: returnable.perPart.total - returnable.perPart.capital,
  });
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Num label={tr("Parts a year")} value={String(annualParts)} onChange={(v) => onAnnual(Math.max(0, Number(v) || 0))} />
        <Num label={tr("Days a container is away")} value={String(cycleDays)} onChange={(v) => onCycle(Math.max(1, Number(v) || 1))} hint={tr("Out, unload, and back")} />
      </div>
      <div className="space-y-2 text-sm">
        <p className="text-muted">
          {trJsx("Best one-way: {oneWay} at {oneCost} a part. Best returnable: {returnable} at {runCost} a part to run, before buying the fleet.", {
            oneWay: <b className="text-ink">{oneWay.container.name.split(" · ")[0]}</b>,
            oneCost: cost4(oneWay.perPart.total),
            returnable: <b className="text-ink">{returnable.container.name.split(" · ")[0]}</b>,
            runCost: cost4(returnable.perPart.total - returnable.perPart.capital),
          })}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <MiniStat label={tr("Fleet needed")} value={`${num(r.fleet, 0)}`} />
          <MiniStat label={tr("Fleet cost")} value={money(r.capital, 0)} />
          <MiniStat label={tr("Saving a year")} value={money(r.annualSaving, 0)} tone={r.annualSaving > 0 ? "ok" : "bad"} />
          <MiniStat label={tr("Pays back in")} value={r.breakEvenMonths == null ? tr("Never") : tr("{n} months", { n: num(r.breakEvenMonths, 1) })} tone={r.breakEvenMonths == null ? "bad" : r.breakEvenMonths <= 12 ? "ok" : undefined} />
        </div>
      </div>
    </div>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: ReactNode; tone?: "ok" | "bad" }) {
  return (
    <div className="rounded-lg bg-panel-2 px-3 py-2">
      <div className="text-xs text-muted">{label}</div>
      <div className={cx("num text-lg font-semibold", tone === "ok" && "text-ok", tone === "bad" && "text-bad")}>{value}</div>
    </div>
  );
}

function Line({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}

function Num({ label, value, onChange, hint, step = "any" }: { label: string; value: string; onChange: (v: string) => void; hint?: string; step?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" min={0} step={step} value={value} onChange={(e) => onChange(e.target.value)} className="num" />
    </Field>
  );
}


// ── Packing report ──────────────────────────────────────────────────────────

type ReportSection = "part" | "box" | "pallet" | "truck";
type SectionLook = { color: string; edges: boolean };

/**
 * Preview of the packing report. Title and notes; each section can be left out; each picture has
 * small buttons to change its colour, turn edges on or off, and view it full size. Print it, or
 * download it as a PDF file. The pictures are drawn from the real part model when there is one.
 */
function ReportModal({ o, item, part, study, look, onClose }: { o: PackOption; item: ItemDetail | null; part: PackPart; study: Study; look: PackLook; onClose: () => void }) {
  const [title, setTitle] = useState(item ? tr("Packing for {part}", { part: item.partNumber }) : tr("Packing study"));
  const [notes, setNotes] = useState("");
  const [background, setBackground] = useState("#ffffff");
  const [include, setInclude] = useState<Record<ReportSection | "costs", boolean>>({ part: true, box: true, pallet: true, truck: true, costs: true });
  const [looks, setLooks] = useState<Record<ReportSection, SectionLook>>({
    part: { color: look.part ?? "#3f7fe0", edges: true },
    box: { color: look.part ?? "#3f7fe0", edges: true },
    pallet: { color: look.container ?? "#c9a36b", edges: true },
    truck: { color: look.container ?? "#c9a36b", edges: true },
  });
  const [pics, setPics] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(true);
  const [full, setFull] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  // Pictures per section; redrawn (shortly after a change) when a colour, edges or background changes.
  useEffect(() => {
    setBusy(true);
    const t = setTimeout(() => {
      const base = { partGeometry: look.partGeometry, board: look.board };
      const shots: { key: string; mode: PackViewMode | "part"; view: "iso" | "front" | "side" | "top"; s: ReportSection }[] = [
        { key: "part", mode: "part", view: "iso", s: "part" },
        { key: "boxIso", mode: "box", view: "iso", s: "box" },
        { key: "boxFront", mode: "box", view: "front", s: "box" },
        { key: "boxSide", mode: "box", view: "side", s: "box" },
        { key: "boxTop", mode: "box", view: "top", s: "box" },
        { key: "palletIso", mode: "pallet", view: "iso", s: "pallet" },
        { key: "palletSide", mode: "pallet", view: "side", s: "pallet" },
        { key: "palletTop", mode: "pallet", view: "top", s: "pallet" },
        { key: "truckIso", mode: "truck", view: "iso", s: "truck" },
      ];
      try {
        const urls = renderStills(
          o,
          shots.map((x) => ({
            mode: x.mode,
            view: x.view,
            background,
            partDims: [part.l, part.w, part.h] as [number, number, number],
            look: {
              ...base,
              edges: looks[x.s].edges,
              part: x.s === "part" || x.s === "box" ? looks[x.s].color : look.part,
              container: x.s === "pallet" || x.s === "truck" ? looks[x.s].color : look.container,
            },
          })),
        );
        setPics(Object.fromEntries(shots.map((x, i) => [x.key, urls[i] ?? ""])));
      } catch {
        setPics({});
      }
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [o, looks, background, look, part.l, part.w, part.h]);

  const lines = reportLines(o, study);
  const grade = BOARD_GRADES.find((g) => g.key === o.container.grade);
  const facts: Record<ReportSection, string[][]> = {
    part: [
      [tr("Part"), item ? tr("{part} rev {rev}", { part: item.partNumber, rev: item.revision }) : tr("Entered by size")],
      [tr("Size"), `${part.l} × ${part.w} × ${part.h} mm`],
      [tr("Weight"), `${num(part.weight, 3)} kg`],
      [tr("Packing cost per part"), cost4(o.perPart.container + o.perPart.dunnage + o.perPart.pallet)],
      [tr("Freight per part"), cost4(o.perPart.freight)],
      [tr("Total per part"), cost4(o.perPart.total)],
    ],
    box: [
      [tr("Container"), o.container.name],
      [tr("Outside size"), `${num(o.outer.l, 0)} × ${num(o.outer.w, 0)} × ${num(o.outer.h, 0)} mm`],
      [tr("Inside"), `${num(o.container.l, 0)} × ${num(o.container.w, 0)} × ${num(o.container.h, 0)} mm`],
      ...(grade ? [[tr("Board"), tr(grade.label)], [tr("Crush strength"), `${num(cartonStrengthN(o.outer, grade) / 9.81, 0)} kg`]] : []),
      [tr("Price"), money(o.container.cost)],
      [tr("Parts per container"), `${o.box.count} (${o.box.perLayer} × ${o.box.layers}${o.box.perStack > 1 ? ` × ${o.box.perStack}` : ""})`],
      [tr("Pads / dividers"), o.box.pads ? tr("{n} pads", { n: o.box.pads }) : o.box.dividerM2 ? tr("{area} m² dividers", { area: num(o.box.dividerM2, 2) }) : tr("None")],
      [tr("Weight full"), `${num(o.boxGross, 1)} kg`],
      [tr("Load on the bottom one"), `${num(bottomLoadKg(o), 1)} kg`],
    ],
    pallet: [
      [tr("Pallet"), o.pallet.name],
      [tr("Containers per pallet"), `${o.palletLoad.boxes} (${o.palletLoad.perLayer} × ${o.palletLoad.layers})`],
      [tr("Parts per pallet"), num(o.partsPerPallet, 0)],
      [tr("Load size"), `${num(o.pallet.l, 0)} × ${num(o.pallet.w, 0)} × ${num(o.palletLoad.height, 0)} mm`],
      [tr("Weight loaded"), `${num(o.palletLoad.gross, 0)} kg`],
    ],
    truck: [
      [tr("Truck"), o.vehicle.name],
      [tr("Pallets"), String(o.load.pallets)],
      [tr("Containers"), num(o.palletLoad.boxes * o.load.pallets, 0)],
      [tr("Parts"), num(o.partsPerLoad, 0)],
      [tr("Space used"), `${num(truckFill(o) * 100, 0)}%`],
      [tr("Cargo weight"), `${num(o.palletLoad.gross * o.load.pallets, 0)} kg`],
    ],
  };
  const sub = `${item ? `${tr("{part} rev {rev}", { part: item.partNumber, rev: item.revision })} · ${item.description}` : tr("Part entered by size")} · ${new Date().toLocaleDateString(locale())}`;
  const sections: { key: ReportSection; heading: string; main: string; small: [string, string][] }[] = [
    { key: "part", heading: tr("Part"), main: "part", small: [] },
    { key: "box", heading: tr("Container · {name}", { name: o.container.name }), main: "boxIso", small: [["boxFront", tr("Front")], ["boxSide", tr("Side")], ["boxTop", tr("Top")]] },
    { key: "pallet", heading: tr("Pallet"), main: "palletIso", small: [["palletSide", tr("Side")], ["palletTop", tr("Top")]] },
    { key: "truck", heading: tr("Truck"), main: "truckIso", small: [] },
  ];
  const shown = sections.filter((x) => include[x.key]);

  const print = () => {
    const w = window.open("", "_blank", "width=960,height=1100");
    if (!w) return;
    const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const table = (rows: string[][]) => `<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;
    const img = (k: string, cap = "") => (pics[k] ? `<figure><img src="${pics[k]}" alt="">${cap ? `<figcaption>${esc(cap)}</figcaption>` : ""}</figure>` : "");
    const costs = include.costs
      ? `<div class="sec"><h2>${esc(tr("Cost of a full truckload"))}</h2><table><tr><th>${esc(tr("Line"))}</th><th class="r">${esc(tr("Qty"))}</th><th class="r">${esc(tr("Each"))}</th><th class="r">${esc(tr("Cost"))}</th></tr>${lines.rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="r">${esc(r.qty)}</td><td class="r">${esc(r.each)}</td><td class="r">${esc(money(r.total))}</td></tr>`).join("")}<tr class="tot"><td>${esc(tr("Cost per truckload"))}</td><td></td><td></td><td class="r">${esc(money(lines.total))}</td></tr></table></div>`
      : "";
    w.document.write(`<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>@page{size:A4;margin:12mm}body{font:11.5px system-ui,sans-serif;color:#111;margin:0}h1{font-size:19px;margin:0}h2{font-size:13px;margin:12px 0 4px;padding-top:8px;border-top:1px solid #ccc}.m{color:#555}.g2{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}.g3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:6px}table{width:100%;border-collapse:collapse}th,td{padding:3px 5px;border-bottom:1px solid #e3e3e3;text-align:left}th{color:#555;font-weight:500}td.r,th.r{text-align:right}figure{margin:0}img{width:100%;border:1px solid #e3e3e3;border-radius:4px}figcaption{text-align:center;color:#666;font-size:10px}.tot td{font-weight:700}.notes{white-space:pre-wrap;border:1px solid #ddd;border-radius:4px;padding:6px}.sec{break-inside:avoid}</style></head><body>
<h1>${esc(title)}</h1><div class="m">${esc(sub)}</div>
${shown.map((x) => `<div class="sec"><h2>${esc(x.heading)}</h2><div class="g2">${table(facts[x.key])}${img(x.main)}</div>${x.small.length ? `<div class="g3">${x.small.map(([k, c]) => img(k, c)).join("")}</div>` : ""}</div>`).join("")}
${costs}
<div class="sec"><h2>${esc(tr("Packing instruction"))}</h2><p>${esc(instruction(o, study.method))}</p></div>
${notes.trim() ? `<div class="sec"><h2>${esc(tr("Notes"))}</h2><div class="notes">${esc(notes)}</div></div>` : ""}
<p class="m">${esc(tr("Counts use the part's bounding box with {mm} mm clearance. Check the first pack on the floor.", { mm: num(study.margin, 1) }))}</p></body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 400);
  };

  const downloadPdf = async () => {
    setPdfBusy(true);
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      const W = 210, M = 12, colW = (W - M * 3) / 2;
      let y = M;
      const room = (h: number) => {
        if (y + h > 297 - M) {
          doc.addPage();
          y = M;
        }
      };
      doc.setFont("helvetica", "bold").setFontSize(16).text(pdfText(title), M, y + 5);
      y += 9;
      doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(90).text(pdfText(sub), M, y);
      doc.setTextColor(0);
      y += 5;
      const heading = (t: string) => {
        room(14);
        doc.setDrawColor(200).line(M, y, W - M, y);
        y += 5;
        doc.setFont("helvetica", "bold").setFontSize(11).text(pdfText(t), M, y);
        doc.setFont("helvetica", "normal").setFontSize(9);
        y += 4;
      };
      const tableAt = (rows: string[][], x: number, y0: number, w: number) => {
        let yy = y0;
        for (const [k = "", v = ""] of rows) {
          doc.setTextColor(90).text(pdfText(k), x, yy + 3.5);
          const fit = doc.splitTextToSize(pdfText(v), w * 0.68) as string[];
          doc.setTextColor(0).text(fit.length > 1 ? `${fit[0]!.replace(/\s+\S*$/, "")}…` : (fit[0] ?? ""), x + w, yy + 3.5, { align: "right" });
          doc.setDrawColor(230).line(x, yy + 5, x + w, yy + 5);
          yy += 5.5;
        }
        return yy;
      };
      const image = (k: string, x: number, y0: number, w: number) => {
        if (!pics[k]) return y0;
        const h = w * (440 / 640);
        doc.addImage(pics[k]!, "JPEG", x, y0, w, h);
        doc.setDrawColor(225).rect(x, y0, w, h);
        return y0 + h;
      };
      for (const x of shown) {
        const imgH = colW * (440 / 640);
        // Keep a heading with its table and picture.
        room(Math.max(facts[x.key].length * 5.5, imgH) + 16);
        heading(x.heading);
        const end = Math.max(tableAt(facts[x.key], M, y, colW), image(x.main, M * 2 + colW, y, colW));
        y = end + 3;
        if (x.small.length) {
          const sw = (W - M * 2 - 8) / 3;
          room(sw * (440 / 640) + 6);
          x.small.forEach(([k, cap], i) => {
            const xx = M + i * (sw + 4);
            image(k, xx, y, sw);
            doc.setTextColor(110).setFontSize(8).text(pdfText(cap), xx + sw / 2, y + sw * (440 / 640) + 3.5, { align: "center" });
            doc.setTextColor(0).setFontSize(9);
          });
          y += sw * (440 / 640) + 6;
        }
      }
      if (include.costs) {
        heading(tr("Cost of a full truckload"));
        room(lines.rows.length * 5.5 + 8);
        const cols = [M, W - M - 80, W - M - 40, W - M];
        doc.setTextColor(90).text(pdfText(tr("Line")), cols[0]!, y + 3.5).text(pdfText(tr("Qty")), cols[1]!, y + 3.5, { align: "right" }).text(pdfText(tr("Each")), cols[2]!, y + 3.5, { align: "right" }).text(pdfText(tr("Cost")), cols[3]!, y + 3.5, { align: "right" });
        doc.setTextColor(0);
        y += 5.5;
        for (const r of [...lines.rows, { label: tr("Cost per truckload"), qty: "", each: "", total: lines.total, last: true }]) {
          if ("last" in r) doc.setFont("helvetica", "bold");
          doc.text(pdfText(r.label), cols[0]!, y + 3.5).text(pdfText(r.qty), cols[1]!, y + 3.5, { align: "right" }).text(pdfText(r.each), cols[2]!, y + 3.5, { align: "right" }).text(pdfText(money(r.total)), cols[3]!, y + 3.5, { align: "right" });
          doc.setDrawColor(230).line(M, y + 5, W - M, y + 5);
          y += 5.5;
        }
        doc.setFont("helvetica", "normal");
      }
      heading(tr("Packing instruction"));
      const ins = doc.splitTextToSize(pdfText(instruction(o, study.method)), W - M * 2);
      room(ins.length * 4.5);
      doc.text(ins, M, y + 3);
      y += ins.length * 4.5 + 2;
      if (notes.trim()) {
        heading(tr("Notes"));
        const n = doc.splitTextToSize(pdfText(notes), W - M * 2);
        room(n.length * 4.5);
        doc.text(n, M, y + 3);
        y += n.length * 4.5;
      }
      doc.save(`${title.replace(/[^\w.-]+/g, "_") || "packing"}.pdf`);
    } finally {
      setPdfBusy(false);
    }
  };

  const Facts = ({ rows }: { rows: string[][] }) => (
    <dl className="text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 border-b border-line/60 py-1">
          <dt className="text-muted">{k}</dt>
          <dd className="num text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
  /** A picture with its small tools: colour, edges, full size. */
  const Pic = ({ k, cap, s }: { k: string; cap?: string; s: ReportSection }) => (
    <figure className="group relative overflow-hidden rounded-lg ring-1 ring-line" style={{ background }}>
      {pics[k] && !busy ? <img src={pics[k]} alt={cap ?? ""} className="w-full" /> : <div className="aspect-[16/11] animate-pulse bg-panel-2" />}
      {cap && <figcaption className="py-1 text-center text-xs text-muted">{cap}</figcaption>}
      <div className="absolute right-1.5 top-1.5 flex flex-col gap-1">
        <label className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-panel/95 shadow-panel ring-1 ring-line" title={tr("Colour")}>
          <span className="h-4 w-4 rounded-full ring-1 ring-black/10" style={{ background: looks[s].color }} />
          <input type="color" className="sr-only" value={looks[s].color} onChange={(e) => setLooks({ ...looks, [s]: { ...looks[s], color: e.target.value } })} aria-label={tr(SECTION_COLOUR[s])} />
        </label>
        <button type="button" title={looks[s].edges ? tr("Hide edges") : tr("Show edges")} aria-pressed={looks[s].edges} onClick={() => setLooks({ ...looks, [s]: { ...looks[s], edges: !looks[s].edges } })} className={cx("flex h-7 w-7 items-center justify-center rounded-full shadow-panel ring-1 ring-line", looks[s].edges ? "bg-accent text-accent-ink" : "bg-panel/95 text-muted")}>
          <Grid3x3 className="h-3.5 w-3.5" />
        </button>
        <button type="button" title={tr("Full size")} onClick={() => setFull(k)} className="flex h-7 w-7 items-center justify-center rounded-full bg-panel/95 text-muted shadow-panel ring-1 ring-line hover:text-ink">
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </figure>
  );
  return (
    <Modal open wide title={tr("Packing report")} onClose={onClose}>
      <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
        <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <Field label={tr("Report title")}><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} /></Field>
          <Field label={tr("Notes (printed at the end)")}><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
          <Field label={tr("Picture background")}>
            <input type="color" value={background} onChange={(e) => setBackground(e.target.value)} className="h-10 w-16 cursor-pointer rounded border-0 bg-transparent" />
          </Field>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-panel-2 px-3 py-2 text-sm">
          <span className="text-muted">{tr("Include:")}</span>
          {([["part", "Part"], ["box", "Container"], ["pallet", "Pallet"], ["truck", "Truck"], ["costs", "Truckload costs"]] as const).map(([k, l]) => (
            <label key={k} className="flex items-center gap-1.5"><input type="checkbox" checked={include[k]} onChange={(e) => setInclude({ ...include, [k]: e.target.checked })} /> {tr(l)}</label>
          ))}
          {!look.partGeometry && <span className="text-xs text-muted">{tr("Add a 3D model to the part to show its real shape.")}</span>}
        </div>
        {shown.map((x) => (
          <section key={x.key} className="space-y-2">
            <h3 className="font-semibold">{x.heading}</h3>
            <div className="grid gap-4 md:grid-cols-2">
              <Facts rows={facts[x.key]} />
              <Pic k={x.main} s={x.key} />
            </div>
            {x.small.length > 0 && <div className="grid grid-cols-3 gap-2">{x.small.map(([k, c]) => <Pic key={k} k={k} cap={c} s={x.key} />)}</div>}
          </section>
        ))}
        {include.costs && (
          <section>
            <h3 className="mb-1 font-semibold">{tr("Cost of a full truckload")}</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-muted"><th className="py-1 text-left font-medium">{tr("Line")}</th><th className="text-right font-medium">{tr("Qty")}</th><th className="text-right font-medium">{tr("Each")}</th><th className="text-right font-medium">{tr("Cost")}</th></tr></thead>
              <tbody>
                {lines.rows.map((r) => (
                  <tr key={r.label} className="border-t border-line/60"><td className="py-1">{r.label}</td><td className="num text-right">{r.qty}</td><td className="num text-right">{r.each}</td><td className="num text-right">{money(r.total)}</td></tr>
                ))}
                <tr className="border-t border-line font-semibold"><td className="py-1">{tr("Cost per truckload")}</td><td /><td /><td className="num text-right">{money(lines.total)}</td></tr>
              </tbody>
            </table>
          </section>
        )}
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{tr("Close")}</Button>
        <Button onClick={print} disabled={busy}><Printer className="h-4 w-4" /> {tr("Print")}</Button>
        <Button variant="primary" onClick={downloadPdf} disabled={busy || pdfBusy}><FileDown className="h-4 w-4" /> {busy ? tr("Drawing pictures…") : pdfBusy ? tr("Making PDF…") : tr("Download PDF")}</Button>
      </div>
      {full && pics[full] && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={() => setFull(null)} role="dialog" aria-label={tr("Picture full size")}>
          <img src={pics[full]} alt="" className="max-h-full max-w-full rounded-lg shadow-2xl" />
        </div>
      )}
    </Modal>
  );
}

/** What one full truckload costs, line by line. */
function reportLines(o: PackOption, s: Study) {
  const boxes = o.palletLoad.boxes * o.load.pallets;
  const parts = o.partsPerLoad;
  const each = (perPart: number, qty: number) => (qty ? (perPart * parts) / qty : 0);
  const freightTotal = o.perPart.freight * parts;
  const rows = [
    { label: o.container.returnable ? tr("Container trips") : tr("Containers"), qty: num(boxes, 0), each: money(each(o.perPart.container, boxes)), total: o.perPart.container * parts },
    { label: tr("Pads and dividers"), qty: num(boxes, 0), each: money(each(o.perPart.dunnage, boxes)), total: o.perPart.dunnage * parts },
    { label: tr("Pallets and wrap"), qty: num(o.load.pallets, 0), each: money(each(o.perPart.pallet, o.load.pallets)), total: o.perPart.pallet * parts },
    s.freightMode === "load"
      ? { label: tr("Freight ({fixed} + {km} km × {perKm})", { fixed: money(s.freightFixed), km: num(s.distanceKm, 0), perKm: money(s.freightPerKm) }), qty: "1", each: money(freightTotal), total: freightTotal }
      : { label: tr("Freight per pallet"), qty: num(o.load.pallets, 0), each: money(s.freightPerPallet), total: freightTotal },
  ];
  return { rows, total: rows.reduce((a, r) => a + r.total, 0) };
}

// ── Library ─────────────────────────────────────────────────────────────────

const blankAsset: Omit<PackAsset, "id"> = { kind: "carton", code: "", name: "", l: 0, w: 0, h: 0, wall: 4, tare: 0, maxLoad: 0, maxHeight: 0, cost: 0, returnable: false, tripCost: 0, lifeTrips: 1, grade: "C32", active: true };

function Library() {
  const list = useQuery({ queryKey: ["pack-assets"], queryFn: () => api<PackAsset[]>("/pack-assets") });
  const [edit, setEdit] = useState<(Omit<PackAsset, "id"> & { id?: string }) | null>(null);
  const [kind, setKind] = useState("");
  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorNote error={list.error} />;
  const rows = (list.data ?? []).filter((a) => !kind || (kind === "containers" ? ["carton", "tote", "crate"].includes(a.kind) : a.kind === kind));
  return (
    <Card
      pad={false}
      title={<span className="flex items-center gap-2"><Box className="h-4 w-4 text-accent" /> {tr("Containers, pallets and trucks")}</span>}
      actions={<Button variant="primary" onClick={() => setEdit({ ...blankAsset, kind: kind === "pallet" || kind === "vehicle" ? kind : "carton" })}><Plus className="h-4 w-4" /> {tr("Add")}</Button>}
    >
      <div className="border-b border-line px-4 py-2">
        <ViewTabs views={[{ key: "", label: tr("All") }, { key: "containers", label: tr("Containers") }, { key: "pallet", label: tr("Pallets") }, { key: "vehicle", label: tr("Trucks") }]} value={kind} onChange={setKind} />
      </div>
      <Table head={[tr("Code"), tr("Name"), tr("Type"), R(tr("Size mm")), R(tr("Empty kg")), R(tr("Max kg")), R(tr("Price")), tr("Use")]} empty={tr("Nothing here yet.")}>
        {rows.map((a) => (
          <tr key={a.id} className={cx("cursor-pointer hover:bg-panel-2", !a.active && "opacity-50")} onClick={() => setEdit(a)}>
            <Td className="num font-medium">{a.code}</Td>
            <Td>{a.name}</Td>
            <Td><span className="rounded-md bg-panel-2 px-2 py-0.5 text-xs">{tr(KIND_LABEL[a.kind])}</span></Td>
            <Td right className="num">{num(a.l, 0)} × {num(a.w, 0)} × {num(a.h, 0)}</Td>
            <Td right>{a.kind === "vehicle" ? "—" : num(a.tare, 2)}</Td>
            <Td right>{a.maxLoad ? num(a.maxLoad, 0) : "—"}</Td>
            <Td right>{a.kind === "vehicle" ? "—" : money(a.cost)}</Td>
            <Td>{a.kind === "vehicle" ? "" : a.returnable ? <Badge tone="ok">{tr("Returnable · {price} a trip", { price: money(a.tripCost) })}</Badge> : <Badge>{tr("One-way")}</Badge>}</Td>
          </tr>
        ))}
      </Table>
      {edit && <AssetModal value={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function AssetModal({ value, onClose }: { value: Omit<PackAsset, "id"> & { id?: string }; onClose: () => void }) {
  const qc = useQueryClient();
  // New items start with empty number boxes rather than "0".
  const [f, setF] = useState(() => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "number" ? (v === 0 && !value.id ? "" : String(v)) : v])) as Record<string, string | boolean | null>);
  const save = useMutation({
    mutationFn: () => {
      const n = (k: string) => Number(f[k] || 0);
      const body = {
        kind: f.kind, code: f.code, name: f.name,
        l: n("l"), w: n("w"), h: n("h"), wall: n("wall"), tare: n("tare"), maxLoad: n("maxLoad"), maxHeight: n("maxHeight"),
        cost: n("cost"), returnable: !!f.returnable, tripCost: n("tripCost"), lifeTrips: Math.max(1, Math.floor(n("lifeTrips"))),
        grade: f.kind === "carton" ? f.grade || null : null, active: !!f.active,
      };
      return value.id ? api(`/pack-assets/${value.id}`, "PUT", body) : api("/pack-assets", "POST", body);
    },
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["pack-assets"] }), onClose()),
  });
  const k = f.kind as PackAsset["kind"];
  const container = k === "carton" || k === "tote" || k === "crate";
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const N = ({ name, label, hint }: { name: string; label: string; hint?: string }) => (
    <Field label={label} hint={hint} error={fields[name]}>
      <Input type="number" min={0} step="any" className="num" value={String(f[name] ?? "")} onChange={(e) => setF({ ...f, [name]: e.target.value })} />
    </Field>
  );
  return (
    <Modal open title={value.id ? tr("Edit {code}", { code: value.code }) : tr("Add to the packaging library")} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-3 gap-3">
          <Field label={tr("Type")}>
            <Select value={k} onChange={(e) => setF({ ...f, kind: e.target.value })} disabled={!!value.id}>
              {(Object.keys(KIND_LABEL) as PackAsset["kind"][]).map((x) => <option key={x} value={x}>{tr(KIND_LABEL[x])}</option>)}
            </Select>
          </Field>
          <Field label={tr("Code")} error={fields.code}><Input value={String(f.code ?? "")} onChange={(e) => setF({ ...f, code: e.target.value })} required maxLength={30} /></Field>
          <Field label={tr("Name")} error={fields.name}><Input value={String(f.name ?? "")} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={120} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {N({ name: "l", label: k === "pallet" ? tr("Length mm") : tr("Inside length mm") })}
          {N({ name: "w", label: k === "pallet" ? tr("Width mm") : tr("Inside width mm") })}
          {N({ name: "h", label: k === "pallet" ? tr("Deck height mm") : tr("Inside height mm") })}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {container && N({ name: "wall", label: tr("Wall mm") })}
          {k !== "vehicle" && N({ name: "tare", label: tr("Empty weight kg") })}
          {N({ name: "maxLoad", label: k === "vehicle" ? tr("Payload kg") : tr("Max load kg"), hint: tr("0 = no limit") })}
          {k === "pallet" && N({ name: "maxHeight", label: tr("Max loaded height mm"), hint: tr("Deck included") })}
        </div>
        {k === "carton" && (
          <Field label={tr("Board grade")} hint={tr("Used to check how high cartons can be stacked")}>
            <Select value={String(f.grade ?? "")} onChange={(e) => setF({ ...f, grade: e.target.value || null })}>
              <option value="">{tr("Not set (no strength check)")}</option>
              {BOARD_GRADES.map((g) => <option key={g.key} value={g.key}>{tr(g.label)}</option>)}
            </Select>
          </Field>
        )}
        {k !== "vehicle" && (
          <>
            <div className="grid grid-cols-3 gap-3">
              {N({ name: "cost", label: tr("Price each") })}
              <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.returnable} onChange={(e) => setF({ ...f, returnable: e.target.checked })} /> {tr("Returnable")}</label>
            </div>
            {f.returnable && (
              <div className="grid grid-cols-3 gap-3">
                {N({ name: "tripCost", label: tr("Cost per trip"), hint: tr("Return freight, cleaning") })}
                {N({ name: "lifeTrips", label: tr("Trips it lasts") })}
              </div>
            )}
          </>
        )}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {tr("In use (shown in studies)")}</label>
        {!Object.keys(fields).length && <ErrorNote error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={save.isPending}><Pencil className="h-4 w-4" /> {save.isPending ? tr("Saving…") : tr("Save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
