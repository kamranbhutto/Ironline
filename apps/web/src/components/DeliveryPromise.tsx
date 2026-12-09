import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { VendorEditor } from "../pages/Purchasing.tsx";
import { api } from "../api.ts";
import { date, num } from "../format.ts";
import { tr, trn } from "../i18n/index.ts";
import { Badge, Loading, Modal, R, Table, Td } from "./ui.tsx";

export type DeliveryPromise = {
  today: string;
  shipDate: string;
  leadDays: number;
  quotedLeadDays: number;
  lines: {
    quoteLineId: string;
    lineNo: number;
    description: string;
    quantity: number;
    shipDate: string;
    materialReady: string;
    untrackedMaterials: string[];
    noSteps: boolean;
    steps: { jobKey: string; workCenterCode: string | null; hours: number; start: string; end: string; waitDays: number; forPiece: string | null }[];
  }[];
  materials: {
    itemId: string;
    partNumber: string;
    description: string;
    uom: string;
    need: number;
    onHand: number;
    committed: number;
    free: number;
    vendor: string | null;
    leadDays: number | null;
    fromOrders: { label: string; date: string; quantity: number }[];
    toBuy: number;
    arrival: string | null;
    readyDate: string;
    source: "stock" | "order" | "buy" | "unknown";
  }[];
  unchecked: { noVendor: string[]; freeText: string[]; noSteps: number[]; uncertainOrders: { po: string; part: string; why: "draft" | "no_date" | "late" }[] };
};

export const usePromise = (quoteId: string | undefined, lineIds: string[] = [], enabled = true) =>
  useQuery({
    queryKey: ["quote-promise", quoteId, lineIds.join(",")],
    queryFn: () => api<DeliveryPromise>(`/quotes/${quoteId}/promise${lineIds.length ? `?lineIds=${lineIds.join(",")}` : ""}`),
    enabled: !!quoteId && enabled,
  });

/** The part's vendors and lead times, edited right from the delivery date. */
function VendorsModal({ itemId, title, onClose }: { itemId: string; title: string; onClose: () => void }) {
  const v = useQuery({ queryKey: ["item-vendors", itemId], queryFn: () => api<Parameters<typeof VendorEditor>[0]["current"]>(`/items/${itemId}/vendors`) });
  return (
    <Modal open onClose={onClose} title={title} wide>
      <p className="mb-3 text-sm text-muted">{tr("The main vendor's lead time is used to date what must be bought.")}</p>
      {v.data ? <VendorEditor itemId={itemId} current={v.data} /> : <Loading />}
    </Modal>
  );
}

/** Where a material comes from, in words. */
function Source({ m }: { m: DeliveryPromise["materials"][number] }) {
  const [open, setOpen] = useState(false);
  if (m.source === "stock") return <Badge tone="ok">{tr("In stock")}</Badge>;
  const orders = m.fromOrders.map((o) => tr("{po} due {date}", { po: o.label, date: date(o.date) })).join(", ");
  if (m.source === "order") return <span className="text-sm">{tr("On order: {orders}", { orders })}</span>;
  if (m.source === "unknown")
    return (
      <span className="text-sm text-bad">
        {tr("Buy {quantity} {unit}: no vendor lead time set", { quantity: num(m.toBuy, 4), unit: m.uom })}{" "}
        <button type="button" className="underline" onClick={() => setOpen(true)}>{tr("Set a vendor")}</button>
        {open && <VendorsModal itemId={m.itemId} title={tr("Vendors for {part}", { part: m.partNumber })} onClose={() => setOpen(false)} />}
      </span>
    );
  return (
    <span className="text-sm text-warn">
      {tr("Buy {quantity} {unit} from {vendor} today: arrives {date} ({n} days)", { quantity: num(m.toBuy, 4), unit: m.uom, vendor: m.vendor ?? "", date: date(m.arrival), n: m.leadDays ?? 0 })}
      {orders && <span className="block text-xs text-muted">{tr("After {orders}", { orders })}</span>}
    </span>
  );
}

/** The full explanation of a delivery date: what limits it, material by material and step by step. */
export function PromiseDetail({ p }: { p: DeliveryPromise }) {
  const limiting = p.materials.reduce<DeliveryPromise["materials"][number] | null>((a, m) => (m.readyDate > (a?.readyDate ?? p.today) ? m : a), null);
  const gaps = p.unchecked.noVendor.length + p.unchecked.freeText.length + p.unchecked.noSteps.length + p.unchecked.uncertainOrders.length;
  const why = { draft: tr("not sent to the vendor yet"), no_date: tr("no due date"), late: tr("already late") };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        {tr("If this quote is won today. Material: free stock after the jobs already open, then open purchase orders, then the vendor's lead time. Shop: each step waits for its work center's current queue (Monday to Friday), and one day is kept to inspect and pack.")}
      </p>
      {limiting && <p className="text-sm">{tr("Material is the limit: {part} is ready on {date}.", { part: limiting.partNumber, date: date(limiting.readyDate) })}</p>}
      {gaps > 0 && (
        <div className="rounded-xl bg-bad-soft px-4 py-3 text-sm ring-1 ring-bad/30">
          <p className="font-medium text-bad">{tr("Not checked, so the date may be too early:")}</p>
          <ul className="mt-1 list-disc pl-5">
            {p.unchecked.noVendor.length > 0 && <li>{tr("No vendor lead time for {parts}", { parts: p.unchecked.noVendor.join(", ") })}</li>}
            {p.unchecked.freeText.length > 0 && <li>{tr("Free-text materials (not stock items): {list}", { list: p.unchecked.freeText.join(", ") })}</li>}
            {p.unchecked.uncertainOrders.map((u) => (
              <li key={u.po + u.part}>{tr("{po} for {part} is counted, but it is {why}", { po: u.po, part: u.part, why: why[u.why] })}</li>
            ))}
            {p.unchecked.noSteps.length > 0 && <li>{tr("Lines with no steps to plan: {list}", { list: p.unchecked.noSteps.join(", ") })}</li>}
          </ul>
        </div>
      )}
      <div>
        <h3 className="mb-1 text-sm font-semibold">{tr("Material")}</h3>
        <Table head={[tr("Item"), R(tr("Needed")), R(tr("Free now")), tr("Comes from"), tr("Ready")]} empty={tr("No stock items on these lines.")}>
          {p.materials.map((m) => (
            <tr key={m.itemId}>
              <Td>
                <Link to={`/items/${m.itemId}`} className="font-medium text-accent hover:underline">{m.partNumber}</Link>
                <div className="max-w-56 truncate text-xs text-muted">{m.description}</div>
              </Td>
              <Td right>{num(m.need, 4)} {m.uom}</Td>
              <Td right>
                {num(m.free, 4)}
                {m.committed > 0 && <div className="text-xs text-muted">{tr("{n} kept for open jobs", { n: num(m.committed, 4) })}</div>}
              </Td>
              <Td className="min-w-64 whitespace-normal!"><Source m={m} /></Td>
              <Td>{m.source === "unknown" ? "?" : date(m.readyDate)}</Td>
            </tr>
          ))}
        </Table>
      </div>
      {p.lines.map((l) => (
        <div key={l.quoteLineId}>
          <h3 className="mb-1 text-sm font-semibold">
            {tr("Line {n}: {description}", { n: l.lineNo, description: l.description })} · {tr("ships {date}", { date: date(l.shipDate) })}
          </h3>
          <Table head={[tr("Step"), tr("Work center"), R(tr("Hours")), tr("Queue before"), tr("Start"), tr("End")]} empty={tr("No steps to plan.")}>
            {l.steps.map((s, i) => (
              <tr key={i}>
                <Td>{s.forPiece ? tr("Piece: {part}", { part: s.forPiece }) : tr("This part")}</Td>
                <Td>{s.workCenterCode ?? "—"}</Td>
                <Td right>{num(s.hours, 1)}</Td>
                <Td>{s.waitDays > 0 ? <span className="text-warn">{trn(Math.ceil(s.waitDays), "{n} working day", "{n} working days")}</span> : <span className="text-muted">{tr("Free")}</span>}</Td>
                <Td>{date(s.start)}</Td>
                <Td>{date(s.end)}</Td>
              </tr>
            ))}
          </Table>
        </div>
      ))}
    </div>
  );
}

/** Quote tab: the calculated delivery date next to the quoted lead time. */
export function PromisePanel({ quoteId, quotedDays, onUse, editable }: { quoteId: string; quotedDays: number; onUse: (days: number) => void; editable: boolean }) {
  const q = usePromise(quoteId);
  if (q.isLoading) return <Loading />;
  if (!q.data) return null;
  const p = q.data;
  const late = p.leadDays > quotedDays;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl bg-panel-2 px-4 py-3 ring-1 ring-line">
        <div>
          <div className="text-xs text-muted">{tr("Earliest ship date")}</div>
          <div className="text-lg font-semibold">{date(p.shipDate)}</div>
        </div>
        <div>
          <div className="text-xs text-muted">{tr("Calculated lead time")}</div>
          <div className="text-lg font-semibold">{trn(p.leadDays, "{n} day", "{n} days")}</div>
        </div>
        <div>
          <div className="text-xs text-muted">{tr("On the quote")}</div>
          <div className={late ? "text-lg font-semibold text-bad" : "text-lg font-semibold"}>{trn(quotedDays, "{n} day", "{n} days")}</div>
        </div>
        {late && <p className="text-sm text-bad">{tr("The quote promises less time than the shop needs.")}</p>}
        {editable && p.leadDays !== quotedDays && (
          <button type="button" className="ml-auto text-sm font-medium text-accent underline" onClick={() => onUse(p.leadDays)}>
            {tr("Use {n} days on the quote", { n: p.leadDays })}
          </button>
        )}
      </div>
      <PromiseDetail p={p} />
    </div>
  );
}
