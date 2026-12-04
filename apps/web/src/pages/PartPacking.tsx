import { PackageCheck } from "lucide-react";
import { Link } from "react-router";
import type { PackSpec } from "../api.ts";
import { money, num } from "../format.ts";
import { locale, tr } from "../i18n/index.ts";

/** The part page's Packing tab: its saved packing spec, or a way to make one. */
export function PartPacking({ itemId, spec, size }: { itemId: string; spec: PackSpec | null; size: [number, number, number, number] | null }) {
  const open = (
    <Link to={`/packaging/studio?item=${itemId}`} className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink hover:brightness-110">
      <PackageCheck className="h-4 w-4" /> {spec ? tr("Open the packing study") : tr("Work out how to pack it")}
    </Link>
  );
  if (!spec) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="max-w-md text-sm text-muted">
          {tr("No packing set yet. Compare cartons, totes and crates, pallets and trucks, and save the cheapest way to ship this part. It then shows on every job for this part.")}
        </p>
        {size && <p className="num text-xs text-muted">{tr("Packing size {l} × {w} × {h} mm, {kg} kg", { l: num(size[0], 1), w: num(size[1], 1), h: num(size[2], 1), kg: num(size[3], 3) })}</p>}
        {open}
      </div>
    );
  }
  const rows: [string, string][] = [
    [tr("Container"), `${spec.container.code} · ${spec.container.name}`],
    [tr("Inside size"), `${num(spec.container.l, 0)} × ${num(spec.container.w, 0)} × ${num(spec.container.h, 0)} mm`],
    [tr("Parts per container"), tr("{n} ({perLayer} a layer × {layers})", { n: num(spec.perBox, 0), perLayer: spec.perLayer, layers: spec.layers })],
    [tr("Weight full"), `${num(spec.boxGross, 1)} kg`],
    [tr("Pallet"), tr("{code} · {boxes} containers, {parts} parts", { code: spec.pallet.code, boxes: num(spec.boxesPerPallet, 0), parts: num(spec.partsPerPallet, 0) })],
    [tr("Truck"), tr("{code} · {pallets} pallets, {parts} parts", { code: spec.vehicle.code, pallets: num(spec.palletsPerLoad, 0), parts: num(spec.partsPerLoad, 0) })],
    [tr("Cost per part"), money(spec.costPerPart, spec.costPerPart < 1 ? 4 : 2)],
    ...(spec.packagingPerPart != null ? [[tr("Packaging per part (goes on quotes)"), money(spec.packagingPerPart, spec.packagingPerPart < 1 ? 4 : 2)] as [string, string]] : []),
    ...(spec.freightPerPart != null ? [[tr("Freight per part"), money(spec.freightPerPart, spec.freightPerPart < 1 ? 4 : 2)] as [string, string]] : []),
  ];
  return (
    <div className="space-y-4">
      <dl className="divide-y divide-line rounded-lg ring-1 ring-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 px-3 py-2 text-sm">
            <dt className="text-muted">{k}</dt>
            <dd className="num text-right">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">{tr("Saved {date}", { date: new Date(spec.savedAt).toLocaleDateString(locale()) })}</span>
        {open}
      </div>
    </div>
  );
}
