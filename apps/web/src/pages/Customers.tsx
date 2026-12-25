import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, qs, type Contact, type Customer, type InvoiceRow, type QuoteSummary, type SalesOrderSummary } from "../api.ts";
import { Button, ButtonLink, Card, cx, DetailTitle, ErrorNote, Field, InsetField, Input, Loading, MetricCard, Modal, PageHeader, PillTabs, recordCard, SearchBox, Select, Status, TabPanel, Table, Td, Textarea, R, ListBar, ViewTabs } from "../components/ui.tsx";
import { FilesPanel } from "../components/Files.tsx";
import { date, money, moneyIn } from "../format.ts";
import { tr, trn } from "../i18n/index.ts";

type CustomerForm = { name: string; code: string; status: string; email: string; phone: string; website: string; paymentTermsDays: string; notes: string; taxId: string; taxRate: string; line1: string; line2: string; postalCode: string; city: string; region: string; country: string };
const blank: CustomerForm = { name: "", code: "", status: "active", email: "", phone: "", website: "", paymentTermsDays: "30", notes: "", taxId: "", taxRate: "", line1: "", line2: "", postalCode: "", city: "", region: "", country: "" };

function CustomerFields({ form, setForm, fields }: { form: CustomerForm; setForm: (f: CustomerForm) => void; fields: Record<string, string> }) {
  const set = (k: keyof CustomerForm) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field label={tr("Company name")} error={fields.name}>
          <Input value={form.name} onChange={set("name")} required autoFocus />
        </Field>
      </div>
      <Field label={tr("Code")} hint={tr("Leave empty to number automatically")} error={fields.code}>
        <Input value={form.code} onChange={set("code")} />
      </Field>
      <Field label={tr("Status")}>
        <Select value={form.status} onChange={set("status")}>
          <option value="prospect">{tr("Prospect")}</option>
          <option value="active">{tr("Active")}</option>
          <option value="inactive">{tr("Inactive")}</option>
        </Select>
      </Field>
      <Field label={tr("E-mail")} error={fields.email}>
        <Input type="email" value={form.email} onChange={set("email")} />
      </Field>
      <Field label={tr("Phone")}>
        <Input value={form.phone} onChange={set("phone")} />
      </Field>
      <Field label={tr("Website")}>
        <Input value={form.website} onChange={set("website")} />
      </Field>
      <Field label={tr("Payment terms (days)")} error={fields.paymentTermsDays}>
        <Input type="number" min={0} value={form.paymentTermsDays} onChange={set("paymentTermsDays")} />
      </Field>
      <div className="border-t border-line pt-3 text-sm font-semibold sm:col-span-2">{tr("For invoices")}</div>
      <Field label={tr("Address")}><Input value={form.line1} onChange={set("line1")} maxLength={200} /></Field>
      <Field label={tr("Address, second line")}><Input value={form.line2} onChange={set("line2")} maxLength={200} /></Field>
      <Field label={tr("Postal code")}><Input value={form.postalCode} onChange={set("postalCode")} maxLength={30} /></Field>
      <Field label={tr("City")}><Input value={form.city} onChange={set("city")} maxLength={100} /></Field>
      <Field label={tr("State or region")}><Input value={form.region} onChange={set("region")} maxLength={100} /></Field>
      <Field label={tr("Country")}><Input value={form.country} onChange={set("country")} maxLength={60} /></Field>
      <Field label={tr("Tax or company number")}><Input value={form.taxId} onChange={set("taxId")} maxLength={100} /></Field>
      <Field label={tr("Tax % for this customer")} hint={tr("Empty: your shop's usual rate. Enter 0 for no tax.")} error={fields.taxRate}><Input type="number" min={0} max={100} step="any" value={form.taxRate} onChange={set("taxRate")} /></Field>
      <div className="sm:col-span-2">
        <Field label={tr("Notes")}>
          <Textarea value={form.notes} onChange={set("notes")} />
        </Field>
      </div>
    </div>
  );
}

const toBody = ({ line1, line2, postalCode, city, region, country, ...f }: CustomerForm) => ({
  ...f, code: f.code || undefined, paymentTermsDays: Number(f.paymentTermsDays || 0),
  taxId: f.taxId || null, taxRate: f.taxRate === "" ? null : Number(f.taxRate),
  billingAddress: { line1, line2, postalCode, city, region, country },
});

export function CustomersPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [form, setForm] = useState(blank);
  const nav = useNavigate();
  useEffect(() => {
    if (params.get("new") === "1") (setOpen(true), setParams({}, { replace: true }));
  }, [params, setParams]);
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["customers", q, status], queryFn: () => api<Customer[]>(`/customers${qs({ q, status })}`) });
  const create = useMutation({
    mutationFn: () => api<Customer>("/customers", "POST", toBody(form)),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ["customers"] });
      nav(`/customers/${c.id}`);
    },
  });
  const fields = create.error instanceof ApiError ? create.error.fields ?? {} : {};
  return (
    <>
      <PageHeader
        title={tr("Customers")}
        sub={tr("Companies you quote and sell to")}
        actions={
          <Button variant="primary" onClick={() => (setForm(blank), create.reset(), setOpen(true))}>
            <Plus className="h-4 w-4" /> {tr("Add customer")}
          </Button>
        }
      />
      <Card pad={false}>
        <ListBar>
          <ViewTabs views={[{ key: "", label: tr("All") }, { key: "active", label: tr("Active") }, { key: "prospect", label: tr("Prospects") }, { key: "inactive", label: tr("Inactive") }]} value={status} onChange={setStatus} />
          <div className="ml-auto w-full sm:w-72">
            <SearchBox value={q} onChange={setQ} placeholder={tr("Search name or code")} />
          </div>
        </ListBar>
        {list.isLoading ? (
          <Loading />
        ) : (
          <Table head={[tr("Code"), tr("Name"), tr("Contact"), R(tr("Open quotes")), R(tr("Open orders")), tr("Status")]} empty={tr("No customers yet. Add your first one.")}>
            {(list.data ?? []).map((c) => (
              <tr key={c.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/customers/${c.id}`)}>
                <Td className="num text-muted">{c.code}</Td>
                <Td className="font-medium">{c.name}</Td>
                <Td className="text-muted">{c.email ?? c.phone ?? "—"}</Td>
                <Td right>{c.openQuotes}</Td>
                <Td right>{c.openOrders}</Td>
                <Td><Status value={c.status} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal open={open} title={tr("Add customer")} onClose={() => setOpen(false)}>
        <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="space-y-4">
          <CustomerFields form={form} setForm={setForm} fields={fields} />
          {!Object.keys(fields).length && <ErrorNote error={create.error} />}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
            <Button type="submit" variant="primary" disabled={create.isPending}>{tr("Save customer")}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

type CustomerDetail = Customer & { contacts: Contact[]; quotes: QuoteSummary[]; salesOrders: SalesOrderSummary[] };

export function CustomerDetailPage({ role }: { role: string }) {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const c = useQuery({ queryKey: ["customer", id], queryFn: () => api<CustomerDetail>(`/customers/${id}`) });
  const invoices = useQuery({ queryKey: ["invoices", "customer", id], queryFn: () => api<InvoiceRow[]>(`/invoices${qs({ customerId: id })}`), enabled: role !== "operator" });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(blank);
  const [contact, setContact] = useState({ name: "", title: "", email: "", phone: "" });
  const [addingContact, setAddingContact] = useState(false);
  const [tab, setTab] = useState<"quotes" | "orders" | "invoices" | "files">("quotes");
  const [fileCount, setFileCount] = useState<number | undefined>();
  const nav = useNavigate();
  const refresh = () => qc.invalidateQueries({ queryKey: ["customer", id] });
  const save = useMutation({
    mutationFn: () => api(`/customers/${id}`, "PATCH", toBody(form)),
    onSuccess: () => (refresh(), qc.invalidateQueries({ queryKey: ["customers"] }), setEditing(false)),
  });
  const addContact = useMutation({
    mutationFn: () => api(`/customers/${id}/contacts`, "POST", { ...contact, isPrimary: !(c.data?.contacts.length ?? 0) }),
    onSuccess: () => (refresh(), setContact({ name: "", title: "", email: "", phone: "" }), setAddingContact(false)),
  });
  const makePrimary = useMutation({ mutationFn: (cid: string) => api(`/contacts/${cid}`, "PATCH", { isPrimary: true }), onSuccess: refresh });
  const removeContact = useMutation({ mutationFn: (cid: string) => api(`/contacts/${cid}`, "DELETE"), onSuccess: refresh });

  if (c.error) return <ErrorNote error={c.error} />;
  if (!c.data) return <Loading />;
  const d = c.data;
  const startEdit = () => {
    setForm({
      name: d.name,
      code: d.code,
      status: d.status,
      email: d.email ?? "",
      phone: d.phone ?? "",
      website: d.website ?? "",
      paymentTermsDays: String(d.paymentTermsDays ?? 30),
      notes: d.notes ?? "",
      taxId: d.taxId ?? "",
      taxRate: d.taxRate == null ? "" : String(d.taxRate),
      ...Object.fromEntries((["line1", "line2", "postalCode", "city", "region", "country"] as const).map((k) => [k, d.billingAddress?.[k] ?? ""])) as Pick<CustomerForm, "line1" | "line2" | "postalCode" | "city" | "region" | "country">,
    });
    save.reset();
    setEditing(true);
  };
  const onAddContact = (e: FormEvent) => (e.preventDefault(), addContact.mutate());
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};

  const won = d.quotes.filter((q) => q.status === "won").length;
  const decided = d.quotes.filter((q) => q.status === "won" || q.status === "lost").length;
  const openQuotes = d.quotes.filter((q) => q.status === "draft" || q.status === "sent");
  const openOrders = d.salesOrders.filter((o) => o.status === "confirmed" || o.status === "in_production" || o.status === "ready");
  const lifetime = d.salesOrders.filter((o) => o.status !== "cancelled").reduce((a, o) => a + o.totalPrice, 0);
  const primary = d.contacts.find((x) => x.isPrimary);

  return (
    <>
      <DetailTitle
        parent={{ to: "/customers", label: tr("Customers") }}
        title={d.name}
        badge={<Status value={d.status} />}
        sub={<><span className="num">{d.code}</span>{primary && <> · {primary.name}{primary.email && ` (${primary.email})`}</>}</>}
        actions={
          <>
            <Button onClick={startEdit}><Pencil className="h-4 w-4" /> {tr("Edit")}</Button>
            <ButtonLink to={`/quotes/new?customer=${d.id}`} variant="primary"><Plus className="h-4 w-4" /> {tr("New quote")}</ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        <MetricCard label={tr("Open quotes")} value={openQuotes.length} tone="accent" note={tr("{amount} quoted", { amount: money(openQuotes.reduce((a, q) => a + q.totalPrice, 0), 0) })} />
        <MetricCard label={tr("Win rate")} value={decided ? `${Math.round((won / decided) * 100)}%` : "—"} tone={decided && won / decided < 0.25 ? "warn" : "ok"} note={decided ? tr("{won} won of {decided} decided", { won, decided }) : tr("No quotes decided yet")} />
        <MetricCard label={tr("Open orders")} value={openOrders.length} tone="ok" note={tr("{amount} in backlog", { amount: money(openOrders.reduce((a, o) => a + o.totalPrice, 0), 0) })} />
        <MetricCard label={tr("Ordered to date")} value={money(lifetime, 0)} tone="line" note={trn(d.salesOrders.length, "{n} order", "{n} orders")} />
        <MetricCard label={tr("Payment terms")} value={tr("{n} days", { n: d.paymentTermsDays })} tone="line" note={tr("From invoice date")} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <section className={recordCard}>
          <div className="text-[15px] font-medium">{tr("Customer {code}", { code: d.code })}</div>
          <div className="mt-1 text-[26px] font-semibold leading-tight">{d.name}</div>
          <div className="mt-4 space-y-3">
            <InsetField label={tr("E-mail")}>{d.email ? <a href={`mailto:${d.email}`} className="block truncate text-[15px] text-accent hover:underline">{d.email}</a> : <div className="text-[15px] text-muted">—</div>}</InsetField>
            <div className="grid grid-cols-2 gap-3">
              <InsetField label={tr("Phone")}><div className="truncate text-[15px]">{d.phone || "—"}</div></InsetField>
              <InsetField label={tr("Website")}><div className="truncate text-[15px]">{d.website || "—"}</div></InsetField>
            </div>
            {d.notes && <InsetField label={tr("Notes")}><div className="whitespace-pre-wrap text-sm leading-relaxed">{d.notes}</div></InsetField>}
          </div>
          <div className="mt-5 flex items-center justify-between">
            <h3 className="font-semibold">{tr("Contacts")}</h3>
            {!addingContact && <Button variant="ghost" onClick={() => setAddingContact(true)}><Plus className="h-4 w-4" /> {tr("Add")}</Button>}
          </div>
          <ul className="mt-2 space-y-2">
            {d.contacts.map((ct) => (
              <li key={ct.id} className={cx("flex items-start gap-3 rounded-lg px-3 py-2 ring-1", ct.isPrimary ? "bg-accent-soft/50 ring-accent/40" : "ring-line")}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-panel-2 text-xs font-semibold">{ct.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span>
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">{ct.name} {ct.isPrimary && <span className="ml-1 text-xs font-normal text-accent">{tr("Primary")}</span>}</div>
                  {[ct.title, ct.email, ct.phone].some(Boolean) && <div className="truncate text-xs text-muted">{[ct.title, ct.email, ct.phone].filter(Boolean).join(" · ")}</div>}
                </div>
                <div className="flex shrink-0 gap-1">
                  {!ct.isPrimary && (
                    <button type="button" title={tr("Make primary")} aria-label={tr("Make {name} the primary contact", { name: ct.name })} onClick={() => makePrimary.mutate(ct.id)} className="rounded p-1 text-muted hover:text-accent"><Star className="h-4 w-4" /></button>
                  )}
                  <button type="button" title={tr("Remove")} aria-label={tr("Remove {name}", { name: ct.name })} onClick={() => removeContact.mutate(ct.id)} className="rounded p-1 text-muted hover:text-bad"><Trash2 className="h-4 w-4" /></button>
                </div>
              </li>
            ))}
          </ul>
          {d.contacts.length === 0 && !addingContact && <p className="py-2 text-sm text-muted">{tr("No contacts yet.")}</p>}
          {addingContact && (
            <form onSubmit={onAddContact} className="mt-3 grid gap-2 border-t border-line pt-3">
              <Input aria-label={tr("Contact name")} placeholder={tr("Name")} value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} required />
              <div className="grid grid-cols-2 gap-2">
                <Input aria-label={tr("Title")} placeholder={tr("Title")} value={contact.title} onChange={(e) => setContact({ ...contact, title: e.target.value })} />
                <Input aria-label={tr("Phone")} placeholder={tr("Phone")} value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} />
              </div>
              <Input type="email" aria-label={tr("E-mail")} placeholder={tr("E-mail")} value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
              <ErrorNote error={addContact.error} />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setAddingContact(false)}>{tr("Cancel")}</Button>
                <Button type="submit" variant="primary" disabled={addContact.isPending}>{tr("Save contact")}</Button>
              </div>
            </form>
          )}
        </section>

        <TabPanel
          title={tr("Details")}
          tabs={
            <PillTabs
              tabs={[
                { key: "quotes" as const, label: tr("Quotes"), count: d.quotes.length },
                { key: "orders" as const, label: tr("Orders"), count: d.salesOrders.length },
                ...(role !== "operator" ? [{ key: "invoices" as const, label: tr("Invoices"), count: invoices.data?.length }] : []),
                { key: "files" as const, label: tr("Attachments"), count: fileCount },
              ]}
              value={tab}
              onChange={setTab}
            />
          }
        >
          {tab === "quotes" && (
            <Table head={[tr("Quote"), tr("Date"), R(tr("Value")), tr("Status")]} empty={tr("No quotes for this customer yet.")}>
              {d.quotes.map((q) => (
                <tr key={q.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/quotes/${q.id}`)}>
                  <Td className="num font-medium">{q.number}{q.revision > 0 && <span className="text-muted"> r{q.revision}</span>}</Td>
                  <Td>{date(q.createdAt)}</Td>
                  <Td right>{money(q.totalPrice)}</Td>
                  <Td><Status value={q.status} /></Td>
                </tr>
              ))}
            </Table>
          )}
          {tab === "orders" && (
            <Table head={[tr("Order"), tr("Date"), R(tr("Value")), tr("Status")]} empty={tr("No orders yet.")}>
              {d.salesOrders.map((o) => (
                <tr key={o.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/sales-orders/${o.id}`)}>
                  <Td className="num font-medium">{o.number}</Td>
                  <Td>{date(o.orderDate)}</Td>
                  <Td right>{money(o.totalPrice)}</Td>
                  <Td><Status value={o.status} /></Td>
                </tr>
              ))}
            </Table>
          )}
          {tab === "invoices" && (
            <Table head={[tr("Number"), tr("Date"), tr("Due"), R(tr("Total")), R(tr("Still to pay")), tr("Status")]} empty={tr("No invoices here.")}>
              {(invoices.data ?? []).map((v) => (
                <tr key={v.id} className="cursor-pointer hover:bg-panel-2" onClick={() => nav(`/invoices/${v.id}`)}>
                  <Td className="num font-medium">{v.number ?? tr("Draft")}</Td>
                  <Td>{date(v.issueDate)}</Td>
                  <Td>{v.kind === "credit" ? "—" : date(v.dueDate)}</Td>
                  <Td right>{moneyIn(v.currency, v.kind === "credit" ? -v.total : v.total)}</Td>
                  <Td right>{v.balance ? moneyIn(v.currency, v.balance) : "—"}</Td>
                  <Td><Status value={v.state} /></Td>
                </tr>
              ))}
            </Table>
          )}
          {tab === "files" && <FilesPanel entity="customer" entityId={d.id} onCount={setFileCount} height={420} />}
        </TabPanel>
      </div>
      <Modal open={editing} title={tr("Edit customer")} onClose={() => setEditing(false)}>
        <form onSubmit={(e) => (e.preventDefault(), save.mutate())} className="space-y-4">
          <CustomerFields form={form} setForm={setForm} fields={fields} />
          {!Object.keys(fields).length && <ErrorNote error={save.error} />}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setEditing(false)}>{tr("Cancel")}</Button>
            <Button type="submit" variant="primary" disabled={save.isPending}>{tr("Save")}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
