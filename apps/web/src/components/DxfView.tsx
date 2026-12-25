import DxfParser from "dxf-parser";
import { DxfReadError, readFlat } from "@ironline/shared";
import { Ruler } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { locale, tr } from "../i18n/index.ts";
import { cx } from "./ui.tsx";

type P = { x: number; y: number };

/** How close (in screen pixels) a click must be to a corner or hole centre to snap to it. */
const SNAP_PX = 14;
/** A number with a fixed count of decimals, in the chosen language. */
const fixed = (n: number, d: number) => n.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });

/** Flat-pattern viewer: draws lines, polylines, circles and arcs, reports size and cut length, and measures. */
export default function DxfView({ url }: { url: string }) {
  const [data, setData] = useState<{ paths: string[]; snaps: P[]; box: [number, number, number, number]; cut: number; holes: number } | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [picks, setPicks] = useState<P[]>([]);
  const svg = useRef<SVGSVGElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const text = await (await fetch(url, { credentials: "same-origin" })).text();
        // Read with the same reader as nesting, so both show the same shape and size (in mm).
        const flat = readFlat(DxfParser, text);
        // Points a measurement can snap to: corners, arc ends, hole centres and quadrants.
        const snaps: P[] = [];
        let holes = 0;
        for (const d of flat.paths) {
          const c = /^M(-?[\d.]+),(-?[\d.]+)a([\d.]+),/.exec(d);
          if (c) {
            const r = Number(c[3]), x = Number(c[1]) + r, y = Number(c[2]);
            snaps.push({ x, y }, { x: x - r, y }, { x: x + r, y }, { x, y: y - r }, { x, y: y + r });
            holes++;
          } else for (const m of d.matchAll(/[ML ](-?[\d.]+),(-?[\d.]+)(?=[MLAZ]|$)/g)) snaps.push({ x: Number(m[1]), y: Number(m[2]) });
        }
        const { paths, w, h, cut } = flat;
        if (!off) setData({ paths, snaps, box: [0, 0, w, h], cut, holes });
      } catch (err) {
        if (!off) setError(err instanceof DxfReadError && err.reason === "empty" ? tr("No lines, arcs or circles found in this DXF") : err instanceof DxfReadError && err.reason === "unsupported" ? tr("This DXF holds {types}, not cut lines. In CAD, export the flat pattern as lines and arcs.", { types: err.detail }) : tr("This DXF could not be read. Save it again from CAD as an ASCII DXF."));
      }
    })();
    return () => {
      off = true;
    };
  }, [url]);

  if (error) return <div className="flex h-full items-center justify-center text-sm text-bad">{error}</div>;
  if (!data) return <div className="flex h-full items-center justify-center text-sm text-muted">{tr("Loading drawing…")}</div>;
  const [x, y, w, h] = data.box;
  const pad = Math.max(w, h) * 0.05;
  const unit = Math.max(w, h) / 600;

  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!measuring || !svg.current) return;
    const m = svg.current.getScreenCTM();
    if (!m) return;
    let p: P = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    // Snap to the nearest corner, end point or hole centre near the click.
    let best = SNAP_PX / m.a;
    for (const s of data.snaps) {
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d < best) {
        best = d;
        p = s;
      }
    }
    setPicks((prev) => (prev.length >= 2 ? [p] : [...prev, p]));
  };
  const [a, b] = picks;
  const dist = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
  const hint = !measuring ? null : !a ? tr("Click the first point on the drawing") : !b ? tr("Now click the second point") : tr("Click again to start a new measurement");
  return (
    <div className="relative h-full min-h-[320px] w-full rounded-xl bg-panel-2">
      <svg
        ref={svg}
        viewBox={`${x - pad} ${y - pad} ${w + 2 * pad} ${h + 2 * pad}`}
        className={cx("h-full w-full p-4", measuring && "cursor-crosshair")}
        onClick={pick}
      >
        {data.paths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="var(--accent)" strokeWidth={Math.max(w, h) / 600} vectorEffect="non-scaling-stroke" />
        ))}
        {picks.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={unit * 5} fill="#F5C518" stroke="#172230" strokeWidth={unit} />
        ))}
        {a && b && <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#F5C518" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
      </svg>
      {dist != null && (
        <div className="num pointer-events-none absolute right-3 top-3 rounded-md bg-[#F5C518] px-2.5 py-1 text-sm font-semibold text-[#172230] shadow-lg">
          {/* i18n-ignore: unit */}
          {fixed(dist, 2)} mm
          <div className="text-xs font-normal">
            X {fixed(Math.abs(a!.x - b!.x), 2)} · Y {fixed(Math.abs(a!.y - b!.y), 2)}
          </div>
        </div>
      )}
      {hint && <div className="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 rounded-lg bg-[#172230]/85 px-3 py-1.5 text-xs text-white">{hint}</div>}
      <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-xl bg-[#172230]/90 p-1 shadow-xl">
        <button
          type="button"
          title={tr("Measure: click two points")}
          aria-label={tr("Measure")}
          aria-pressed={measuring}
          className={cx("flex h-9 w-9 items-center justify-center rounded-lg transition-colors", measuring ? "bg-[#4f6fe0] text-white" : "text-white/85 hover:bg-white/10 hover:text-white")}
          onClick={() => {
            setMeasuring((v) => !v);
            setPicks([]);
          }}
        >
          <Ruler className="h-4 w-4" />
        </button>
      </div>
      <div className="num absolute left-3 top-3 rounded-lg bg-panel/90 px-2.5 py-1.5 text-xs shadow-panel">
        <div className="text-muted">{tr("Flat size")}</div>
        {/* i18n-ignore: unit */}
        <div className="font-medium">{`${fixed(w, 2)} × ${fixed(h, 2)} mm`}</div>
        <div className="mt-1 text-muted">{tr("Cut length {cut} · {n} holes", { cut: fixed(data.cut, 1), n: data.holes })}</div>
      </div>
    </div>
  );
}
