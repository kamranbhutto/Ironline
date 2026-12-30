import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, qs, type Item, type ItemDetail, type WorkCenter } from "../api.ts";
import { BomBuilder } from "../components/BomBuilder.tsx";
import { FilesPanel, PendingFiles, pollWhilePreparing, uploadFiles, type FileRow } from "../components/Files.tsx";
import { InspectionPlan } from "../components/InspectionPlan.tsx";
import { PartStock } from "./Inventory.tsx";
import { PartPacking } from "./PartPacking.tsx";
import { MaterialSheet, PartFlat, type FlatPattern } from "./Nesting.tsx";
import { Badge, Button, ButtonLink, Card, cx, DetailTitle, ErrorNote, InsetField, insetControl, Loading, MetricCard, Modal, PageHeader, PillTabs, recordCard, SearchBox, Status, TabPanel, Table, Td, R, ListBar, ViewTabs } from "../components/ui.tsx";
import { money, num, unitCost, unitPrice } from "../format.ts";
import { tr, trn } from "../i18n/index.ts";

const TYPES = [
  ["manufactured", "Made in house"],
  ["purchased", "Bought finished"],
  ["material", "Raw material"],
  ["service", "Outside service"],
] as const;
const typeLabel = (t: string) => {
  const l = TYPES.find((x) => x[0] === t)?.[1];
  return l ? tr(l) : t;
};

export function ItemsPage() {
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [picked, setPicked] = useState<Item[] | null>(null); // null: not choosing parts to delete
  const [deleting, setDeleting] = useState<Item[] | null>(null);
  const nav = useNavigate();
  const toggle = (i: Item) => setPicked((p) => (p ?? []).some((x) => x.id === i.id) ? p!.filter((x) => x.id !== i.id) : [...(p ?? []), i]);
  const list = useQuery({ queryKey: ["items", q, type], queryFn: () => api<Item[]>(`/items${qs({ q, type })}`) });
  return (
    <>
      <PageHeader
        title={tr("Parts & materials")}
        sub={tr("Everything you make, buy or stock, with routings and bills of material")}
        actions={picked ? (
          <>
            <Button onClick={() => setPicked(null)}>{tr("Cancel")}</Button>
            <Button variant="danger" disabled={!picked.length} onClick={() => setDeleting(picked)}><Trash2 className="h-4 w-4" /> {picked.length ? trn(picked.length, "Delete {n} part", "Delete {n} parts") : tr("Tick the parts to delete")}</Button>
          </>
        ) : (
          <>
            <Button variant="danger" disabled={!list.data?.length} onClick={() => setPicked([])}><Trash2 className="h-4 w-4" /> {tr("Delete parts")}</Button>
            <ButtonLink to="/items/new" variant="primary"><Plus className="h-4 w-4" /> {tr("Add part")}</ButtonLink>
          </>
        )}
      />
      <Card pad={false}>
        <ListBar>
          <ViewTabs views={[{ key: "", label: tr("All") }, { key: "manufactured", label: tr("Made in house") }, { key: "purchased", label: tr("Bought") }, { key: "material", label: tr("Raw material") }, { key: "service", label: tr("Services") }]} value={type} onChange={setType} />
          <div className="ml-auto w-full sm:w-72">
            <SearchBox value={q} onChange={setQ} placeholder={tr("Search part number or description")} />
          </div>
        </ListBar>
        {list.isLoading ? <Loading /> : (
          <Table head={[tr("Part number"), tr("Rev"), tr("Description"), tr("Type"), R(tr("Unit cost")), R(tr("Price")), ""]} empty={tr("No parts yet.")}>
            {(list.data ?? []).map((i) => (
              <tr key={i.id} className="cursor-pointer hover:bg-panel-2" onClick={() => (picked ? toggle(i) : nav(`/items/${i.id}`))}>
                <Td className="num font-medium">
                  {picked && <input type="checkbox" className="mr-3 h-4 w-4 align-middle" aria-label={tr("Choose {name}", { name: i.partNumber })} checked={picked.some((x) => x.id === i.id)} onChange={() => toggle(i)} onClick={(e) => e.stopPropagation()} />}
                  {i.partNumber}
                </Td>
                <Td>{i.revision}</Td>
                <Td className="max-w-80 truncate">{i.description}</Td>
                <Td><span className="rounded-md bg-panel-2 px-2 py-0.5 text-xs">{typeLabel(i.type)}</span></Td>
                <Td right>{i.unitCost ? unitCost(i.unitCost) : "—"}</Td>
                <Td right>{i.salePrice ? unitPrice(i.salePrice) : "—"}</Td>
                <Td right>
                  <span className="inline-flex items-center gap-2">
                    {!i.active && <Status value="inactive" />}
                    {!picked && <Button variant="ghost" className="-my-2" aria-label={tr("Delete {name}", { name: i.partNumber })} title={tr("Delete part")} onClick={(e) => (e.stopPropagation(), setDeleting([i]))}><Trash2 className="h-4 w-4" /></Button>}
                  </span>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {deleting && <DeleteParts parts={deleting} onClose={() => (setDeleting(null), setPicked(null))} onDeleted={() => (setDeleting(null), setPicked(null))} />}
    </>
  );
}

/** Ask, then delete one or more parts. Parts already used stay, and the dialog says why. */
function DeleteParts({ parts, onClose, onDeleted }: { parts: Pick<Item, "id" | "partNumber">[]; onClose: () => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: async () => {
      const kept: { name: string; why: string }[] = [];
      for (const p of parts) await api(`/items/${p.id}`, "DELETE").catch((e: Error) => kept.push({ name: p.partNumber, why: e.message }));
      return kept;
    },
    onSuccess: (kept) => {
      if (kept.length < parts.length) qc.invalidateQueries({ queryKey: ["items"] });
      if (!kept.length) onDeleted();
    },
  });
  const kept = del.data ?? [];
  const gone = del.data ? parts.length - kept.length : 0;
  return (
    <Modal open title={parts.length === 1 ? tr("Delete {name}?", { name: parts[0]!.partNumber }) : trn(parts.length, "Delete {n} part?", "Delete {n} parts?")} onClose={onClose}>
      {!kept.length ? (
        <>
          {parts.length > 1 && <p className="num mb-2 max-h-40 overflow-auto text-sm font-medium">{parts.map((p) => p.partNumber).join(", ")}</p>}
          <p className="text-sm">{tr("The part and its drawings are deleted for good. Only a part that was never used can be deleted.")}</p>
        </>
      ) : (
        <div className="space-y-2 text-sm">
          {gone > 0 && <p className="text-ok">{trn(gone, "{n} part deleted.", "{n} parts deleted.")}</p>}
          <p>{tr("Not deleted:")}</p>
          <ul className="max-h-60 space-y-1.5 overflow-auto">{kept.map((k) => <li key={k.name}><b className="num">{k.name}</b>: {k.why}</li>)}</ul>
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose} disabled={del.isPending}>{kept.length ? tr("Close") : tr("Cancel")}</Button>
        {!kept.length && <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate()}>{parts.length === 1 ? tr("Delete part") : trn(parts.length, "Delete {n} part", "Delete {n} parts")}</Button>}
      </div>
    </Modal>
  );
}

type PartTab = "files" | "cost" | "stock" | "packing" | "sheet";
type Op = { workCenterId: string; description: string; setupHours: string; runHoursPerUnit: string };
type Bom = { componentItemId: string; quantityPer: string; scrapPct: string };
type Form = { partNumber: string; revision: string; description: string; type: string; uom: string; unitCost: string; salePrice: string; active: boolean; routing: Op[]; bom: Bom[] };
const blank: Form = { partNumber: "", revision: "A", description: "", type: "manufactured", uom: "ea", unitCost: "0", salePrice: "0", active: true, routing: [], bom: [] };

/** The part as the form holds it; also tells whether something is not saved yet. */
const formOf = (d: ItemDetail): Form => ({
  partNumber: d.partNumber,
  revision: d.revision,
  description: d.description,
  type: d.type,
  uom: d.uom,
  unitCost: String(d.unitCost),
  salePrice: String(d.salePrice),
  active: d.active,
  routing: d.routing.map((r) => ({ workCenterId: r.workCenterId, description: r.description ?? "", setupHours: String(r.setupHours), runHoursPerUnit: String(r.runHoursPerUnit) })),
  bom: d.bom.map((b) => ({ componentItemId: b.componentItemId, quantityPer: String(b.quantityPer), scrapPct: String(b.scrapPct) })),
});

export function ItemEditorPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const item = useQuery({ queryKey: ["item", id], queryFn: () => api<ItemDetail>(`/items/${id}`), enabled: !!id });
  const wcs = useQuery({ queryKey: ["work-centers"], queryFn: () => api<WorkCenter[]>("/work-centers") });
  const parts = useQuery({ queryKey: ["items", "", ""], queryFn: () => api<Item[]>("/items") });
  const files = useQuery({ queryKey: ["files", "item", id], queryFn: () => api<FileRow[]>(`/files?entity=item&entityId=${id}`), enabled: !!id, refetchInterval: pollWhilePreparing });
  const [sp] = useSearchParams();
  const [form, setForm] = useState<Form>(() => (sp.get("type") === "material" ? { ...blank, type: "material" } : blank));
  const [tab, setTab] = useState<PartTab>((sp.get("tab") as PartTab) || "files");
  const [fileCount, setFileCount] = useState<number | undefined>();
  const [queued, setQueued] = useState<File[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const uploadError = (useLocation().state as { uploadError?: string } | null)?.uploadError;

  useEffect(() => {
    const d = item.data;
    if (!d) return;
    setForm(formOf(d));
  }, [item.data]);

  const save = useMutation({
    mutationFn: (_files?: File[]) => {
      const body = {
        ...form,
        unitCost: Number(form.unitCost || 0),
        salePrice: Number(form.salePrice || 0),
        routing: form.routing.map((r) => ({ ...r, setupHours: Number(r.setupHours || 0), runHoursPerUnit: Number(r.runHoursPerUnit || 0) })),
        bom: form.bom.map((b) => ({ ...b, quantityPer: Number(b.quantityPer || 0), scrapPct: Number(b.scrapPct || 0) })),
      };
      return id ? api<ItemDetail>(`/items/${id}`, "PUT", body) : api<ItemDetail>("/items", "POST", body);
    },
    onSuccess: async (saved, dropped) => {
      const toUpload = dropped ?? queued;
      qc.invalidateQueries({ queryKey: ["items"] });
      qc.setQueryData(["item", saved.id], saved);
      if (!id) {
        // Drawings dropped before the first save go up now that the part exists.
        let uploadError: string | undefined;
        if (toUpload.length) {
          try {
            await uploadFiles("item", saved.id, toUpload);
          } catch (e) {
            uploadError = tr("The part was saved, but a drawing did not upload: {error}. Drop it again below.", { error: (e as Error).message });
          }
        }
        nav(`/items/${saved.id}`, { replace: true, state: uploadError ? { uploadError } : null });
      }
    },
  });

  const [deleting, setDeleting] = useState(false);
  const dirty = !!item.data && JSON.stringify(form) !== JSON.stringify(formOf(item.data));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (id && !item.data) return item.error ? <ErrorNote error={item.error} /> : <Loading />;
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const rate = (wcId: string) => wcs.data?.find((w) => w.id === wcId)?.hourlyRate ?? 0;
  const laborPerPiece = form.routing.reduce((a, r) => a + Number(r.runHoursPerUnit || 0) * rate(r.workCenterId), 0);
  const setupCost = form.routing.reduce((a, r) => a + Number(r.setupHours || 0) * rate(r.workCenterId), 0);
  const matPerPiece = form.bom.reduce((a, b) => {
    const c = parts.data?.find((p) => p.id === b.componentItemId);
    return a + (c ? c.unitCost * Number(b.quantityPer || 0) * (1 + Number(b.scrapPct || 0) / 100) : 0);
  }, 0);

  const made = form.type === "manufactured";
  const has = form.routing.length > 0 || form.bom.length > 0;
  const cost10 = made ? (has ? setupCost / 10 + laborPerPiece + matPerPiece : null) : Number(form.unitCost || 0);
  const price = Number(form.salePrice || 0);
  const marginPct = cost10 != null && price > 0 ? ((price - cost10) / price) * 100 : null;
  const hoursPerPiece = form.routing.reduce((a, r) => a + Number(r.runHoursPerUnit || 0), 0);
  const custom = /^Q-\d+-\d+$/.test(form.partNumber);

  return (
    <form ref={formRef} onSubmit={(e) => (e.preventDefault(), save.mutate(undefined))}>
      <DetailTitle
        parent={{ to: "/items", label: tr("Parts & materials") }}
        title={id ? <>{form.partNumber}<span className="font-normal text-muted"> {tr("rev {rev}", { rev: form.revision })}</span></> : tr("New part")}
        badge={id ? <Badge tone={custom ? "ok" : "accent"}>{custom ? tr("Custom") : typeLabel(form.type)}</Badge> : undefined}
        sub={id ? form.description : tr("Part number, routing and bill of material")}
        actions={
          <>
            {dirty ? <span className="text-sm text-warn">{tr("Unsaved changes")}</span> : save.isSuccess && <span className="text-sm text-ok">{tr("Saved")}</span>}
            <Button type="submit" variant="primary" disabled={save.isPending}>{save.isPending ? (queued.length ? tr("Saving and uploading…") : tr("Saving…")) : tr("Save part")}</Button>
            {id && <Button variant="danger" onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /> {tr("Delete part")}</Button>}
          </>
        }
      />
      {deleting && item.data && <DeleteParts parts={[item.data]} onClose={() => setDeleting(false)} onDeleted={() => nav("/items", { replace: true })} />}
      {!Object.keys(fields).length && <div className="mb-4"><ErrorNote error={save.error} /></div>}
      {uploadError && <div className="mb-4"><ErrorNote error={new Error(uploadError)} /></div>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        <MetricCard label={made ? tr("Cost per piece") : tr("Unit cost")} value={unitCost(cost10)} tone="line" note={made ? (has ? tr("At a batch of 10") : tr("Add routing and materials")) : tr("Per {unit}", { unit: form.uom || tr("unit") })} />
        <MetricCard label={tr("List price")} value={price ? unitPrice(price) : "—"} tone="accent" note={price ? tr("Per {unit}", { unit: form.uom || tr("unit") }) : tr("Not set")} />
        <MetricCard
          label={tr("Margin")}
          value={marginPct == null ? "—" : `${num(marginPct, 1)}%`}
          tone={marginPct == null ? "line" : marginPct < 15 ? "bad" : "ok"}
          badge={marginPct != null && marginPct < 15 ? <Badge tone="bad">{tr("Under 15%")}</Badge> : undefined}
          note={marginPct == null ? tr("Needs a cost and a price") : made ? tr("At list price, batch of 10") : tr("At list price")}
        />
        {made && <MetricCard label={tr("Setup per job")} value={money(setupCost)} tone="line" note={tr("{hours} h before the first piece", { hours: num(form.routing.reduce((a, r) => a + Number(r.setupHours || 0), 0), 2) })} />}
        {made && <MetricCard label={tr("Run time")} value={`${num(hoursPerPiece * 60, 1)} min`} tone="line" note={trn(form.routing.length, "Per piece over {n} step", "Per piece over {n} steps")} />}
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <section className={recordCard}>
          <div className="text-[15px] font-medium">{typeLabel(form.type)}</div>
          <div className="num mt-1 truncate text-[28px] font-semibold leading-tight">{form.partNumber || tr("New part")}</div>
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <InsetField label={tr("Part number")} className="col-span-2" tone={fields.partNumber ? "bad" : undefined}>
                <input className={cx(insetControl, "num font-medium")} value={form.partNumber} onChange={set("partNumber")} required />
              </InsetField>
              <InsetField label={tr("Revision")}><input className={insetControl} value={form.revision} onChange={set("revision")} /></InsetField>
            </div>
            {fields.partNumber && <div className="text-xs text-bad">{fields.partNumber}</div>}
            <InsetField label={tr("Description")} tone={fields.description ? "bad" : undefined}>
              <textarea rows={2} className={cx(insetControl, "resize-y")} value={form.description} onChange={set("description")} required />
            </InsetField>
            <div className="grid grid-cols-2 gap-3">
              <InsetField label={tr("Type")}>
                <select className={insetControl} value={form.type} onChange={set("type")}>{TYPES.map(([v, l]) => <option key={v} value={v}>{tr(l)}</option>)}</select>
              </InsetField>
              <InsetField label={tr("Unit")}><input className={insetControl} value={form.uom} onChange={set("uom")} list="units" /></InsetField>
              <datalist id="units">{["ea", tr("sheet"), "m²", "m", "mm", "kg", "l", "sq ft", "ft", "lb"].map((u) => <option key={u} value={u} />)}</datalist>
              {made ? (
                <InsetField label={tr("Cost per piece (from routing)")}>
                  <div className="num text-[15px]">{unitCost(cost10)}</div>
                </InsetField>
              ) : (
                <InsetField label={tr("Unit cost")}><input type="number" step="0.0001" min={0} className={cx(insetControl, "num")} value={form.unitCost} onChange={set("unitCost")} /></InsetField>
              )}
              <InsetField label={tr("List price")}><input type="number" step="0.0001" min={0} className={cx(insetControl, "num")} value={form.salePrice} onChange={set("salePrice")} /></InsetField>
            </div>
            <InsetField label={tr("Status")} tone={form.active ? "ok" : undefined}>
              <select className={insetControl} value={form.active ? "1" : "0"} onChange={(e) => setForm({ ...form, active: e.target.value === "1" })}>
                <option value="1">{tr("Active")}</option>
                <option value="0">{tr("Inactive (hidden from new quotes)")}</option>
              </select>
            </InsetField>
          </div>
        </section>

        <TabPanel
          title={tr("Details")}
          tabs={
            <PillTabs<PartTab>
              tabs={[
                { key: "files", label: tr("Drawings & 3D"), count: fileCount },
                { key: "cost", label: tr("Cost"), disabled: !made },
                { key: "stock", label: tr("Stock"), disabled: !id },
                { key: "packing", label: tr("Packing"), disabled: !id || form.type === "service" },
                ...(form.type === "manufactured" || form.type === "material" ? [{ key: "sheet" as const, label: form.type === "material" ? tr("Sheet") : tr("Flat pattern"), disabled: !id }] : []),
              ]}
              value={tab}
              onChange={setTab}
            />
          }
        >
          {tab === "files" &&
            (id ? (
              <FilesPanel entity="item" entityId={id} height={460} onCount={setFileCount} />
            ) : (
              <PendingFiles
                files={queued}
                busy={save.isPending}
                onChange={(fs) => {
                  // Drawing first: once the part has a number and description, a dropped drawing
                  // saves the part straight away and opens in the viewer, ready for the routing.
                  if (fs.length > queued.length && form.partNumber.trim() && form.description.trim() && formRef.current?.checkValidity()) {
                    save.mutate(fs);
                  } else {
                    setQueued(fs);
                  }
                }}
              />
            ))}
          {tab === "stock" && id && <PartStock itemId={id} />}
          {tab === "sheet" && id && item.data && form.type === "manufactured" && (
            <PartFlat
              itemId={id}
              flat={(item.data.flat as FlatPattern | null) ?? null}
              files={files.data ?? []}
              onUseInBom={(materialId, perPart) =>
                setForm((f) => ({ ...f, bom: f.bom.map((b) => (b.componentItemId === materialId ? { ...b, quantityPer: String(perPart), scrapPct: "0" } : b)) }))
              }
            />
          )}
          {tab === "sheet" && id && item.data && form.type === "material" && (
            <MaterialSheet key={id} itemId={id} uom={form.uom} sheetL={item.data.sheetL ?? null} sheetW={item.data.sheetW ?? null} thickness={item.data.thickness ?? null} />
          )}
          {tab === "packing" && id && <PartPacking itemId={id} spec={item.data?.packSpec ?? null} size={item.data?.packL ? [item.data.packL, item.data.packW ?? 0, item.data.packH ?? 0, item.data.packWeight ?? 0] : null} />}
          {tab === "cost" && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  [tr("Setup (once per job)"), setupCost],
                  [tr("Labor per piece"), laborPerPiece],
                  [tr("Material per piece"), matPerPiece],
                ].map(([k, v]) => (
                  <div key={k as string} className="rounded-lg bg-panel-2 px-3 py-2.5">
                    <div className="text-xs text-muted">{k}</div>
                    <div className="num mt-0.5 text-lg font-semibold">{unitCost(v as number)}</div>
                  </div>
                ))}
              </div>
              <Table head={[tr("Batch size"), R(tr("Cost each")), R(tr("Batch cost")), R(tr("Margin at list"))]}>
                {[1, 10, 25, 100, 500].map((q) => {
                  const each = setupCost / q + laborPerPiece + matPerPiece;
                  return (
                    <tr key={q}>
                      <Td className="num">{q} {form.uom}</Td>
                      <Td right>{unitCost(each)}</Td>
                      <Td right>{money(each * q)}</Td>
                      <Td right className={price && (price - each) / price < 0.15 ? "text-bad" : "text-muted"}>{price ? `${num(((price - each) / price) * 100, 1)}%` : "—"}</Td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          )}
        </TabPanel>
      </div>

      {(made || form.routing.length > 0 || form.bom.length > 0) &&
        (wcs.data?.length ? (
          <BomBuilder
            partId={id}
            partNumber={form.partNumber}
            description={form.description}
            uom={form.uom}
            routing={form.routing}
            bom={form.bom}
            onRouting={(routing) => setForm((f) => ({ ...f, routing }))}
            onBom={(bom) => setForm((f) => ({ ...f, bom }))}
            workCenters={wcs.data}
            parts={parts.data ?? []}
            unitCost={made ? (has ? setupCost / 10 + laborPerPiece + matPerPiece : null) : Number(form.unitCost || 0)}
            dirty={dirty}
            saving={save.isPending}
            error={save.error}
            onSave={async () => !!formRef.current?.reportValidity() && save.mutateAsync(undefined).then(() => true, () => false)}
          />
        ) : (
          <p className="mt-5 rounded-xl bg-panel p-4 text-sm text-muted shadow-panel ring-1 ring-line/70">{tr("Add work centers first under Setup → Work centers, then build this part's routing here.")}</p>
        ))}

      {id && made && (
        <InspectionPlan
          itemId={id}
          files={files.data ?? []}
          operations={form.routing.map((r, i) => ({
            sequence: (i + 1) * 10,
            label: `${(i + 1) * 10} · ${wcs.data?.find((w) => w.id === r.workCenterId)?.name ?? tr("Step")}${r.description ? ` — ${r.description}` : ""}`,
          }))}
        />
      )}
    </form>
  );
}
