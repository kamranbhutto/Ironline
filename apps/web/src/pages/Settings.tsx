/** Shop settings: the shop's details, its people, and your own password. */
import { useUnsaved } from "../components/Unsaved.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { ROLES } from "@ironline/shared";
import { api, ApiError, type Me } from "../api.ts";
import { Mark } from "../components/Shell.tsx";
import { LangSwitch } from "../components/LangSwitch.tsx";
import { Button, Card, ErrorNote, Field, Input, Loading, Modal, PageHeader, Select, Table, Td, Textarea, ViewTabs } from "../components/ui.tsx";
import { date, label } from "../format.ts";
import { tr } from "../i18n/index.ts";

type Team = {
  members: { userId: string; name: string; email: string; role: string; since: string; lastLogin: string | null }[];
  pending: { id: string; name: string; email: string; role: string; expiresAt: string }[];
};
type LinkInfo = { name: string; token: string; expiresAt: string; kind: "invite" | "reset" };
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "CHF", "AUD", "MAD", "TND", "DZD", "XOF", "AED", "SAR", "PKR", "INR", "PLN", "SEK", "NOK", "DKK", "MXN", "BRL"];
const fieldsOf = (e: unknown) => (e instanceof ApiError ? e.fields ?? {} : {});

/** What each role may do, in a sentence. */
const roleHelp = (r: string) =>
  ({
    owner: tr("Everything, including other owners"),
    admin: tr("Everything except owners"),
    estimator: tr("Quotes, orders, parts, jobs and nesting"),
    planner: tr("Quotes, orders, parts, jobs and nesting"),
    operator: tr("Shop floor: timers, counts, material, inspection"),
    quality: tr("Inspection and files; can look at the rest"),
    purchasing: tr("Vendors, purchase orders, receiving and stock"),
    accounting: tr("Invoices, credit notes and payments; can look at the rest"),
    viewer: tr("Can look at everything, change nothing"),
  })[r] ?? "";

export function SettingsPage({ me }: { me: Me }) {
  const [sp, setSp] = useSearchParams();
  const admin = me.role === "owner" || me.role === "admin";
  const view = admin ? sp.get("view") ?? "shop" : "password";
  return (
    <div className="space-y-5">
      <PageHeader
        title={tr("Settings")}
        sub={me.org.name}
        actions={admin && <ViewTabs views={[{ key: "shop", label: tr("Shop") }, { key: "people", label: tr("People") }, { key: "password", label: tr("My password") }]} value={view} onChange={(v) => setSp({ view: v })} />}
      />
      {view === "shop" ? <ShopForm me={me} /> : view === "people" ? <People me={me} /> : <PasswordForm />}
    </div>
  );
}

function ShopForm({ me }: { me: Me }) {
  const qc = useQueryClient();
  const o = me.org;
  const [f, setF] = useState({ name: o.name, currency: o.currency, address: o.address, phone: o.phone, email: o.email, taxId: o.taxId, taxRate: String(o.taxRate), paymentInfo: o.paymentInfo, invoiceFooter: o.invoiceFooter });
  const save = useMutation({ mutationFn: () => api<Me>("/org", "PUT", { ...f, taxRate: Number(f.taxRate || 0) }), onSuccess: (m) => (qc.setQueryData(["me"], m), qc.invalidateQueries()) });
  useUnsaved(!save.isSuccess && (Object.keys(f) as (keyof typeof f)[]).some((k) => String(f[k] ?? "") !== String(o[k] ?? "")));
  const e = fieldsOf(save.error);
  const set = (k: keyof typeof f) => (ev: { target: { value: string } }) => (save.reset(), setF({ ...f, [k]: ev.target.value }));
  return (
    <Card title={tr("Your shop")} className="max-w-2xl">
      <form className="space-y-4" onSubmit={(ev: FormEvent) => (ev.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr("Company name")} error={e.name}><Input value={f.name} onChange={set("name")} required /></Field>
          <Field label={tr("Currency")} hint={f.currency !== o.currency ? tr("Prices already entered keep their number; they are not converted.") : undefined}>
            <Select value={f.currency} onChange={set("currency")}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          </Field>
        </div>
        <Field label={tr("Address, as printed on quotes and invoices")}><Textarea rows={3} value={f.address} onChange={set("address")} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={tr("Phone")}><Input value={f.phone} onChange={set("phone")} /></Field>
          <Field label={tr("E-mail")} error={e.email}><Input type="email" value={f.email} onChange={set("email")} /></Field>
          <Field label={tr("Tax or company number")}><Input value={f.taxId} onChange={set("taxId")} /></Field>
        </div>
        <h3 className="border-t border-line pt-4 font-semibold">{tr("On invoices")}</h3>
        <Field label={tr("Usual tax %")} error={e.taxRate} hint={tr("For new invoices. You can set another rate per customer, or on one invoice.")}><Input type="number" min={0} max={100} step="any" className="max-w-40" value={f.taxRate} onChange={set("taxRate")} /></Field>
        <Field label={tr("Bank details, how to pay you")}><Textarea rows={3} value={f.paymentInfo} onChange={set("paymentInfo")} /></Field>
        <Field label={tr("Small print at the foot")} hint={tr("For example late payment terms, or what your country's law asks you to print.")}><Textarea rows={3} value={f.invoiceFooter} onChange={set("invoiceFooter")} /></Field>
        {!Object.keys(e).length && <ErrorNote error={save.error} />}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={save.isPending}>{save.isPending ? tr("Saving…") : tr("Save changes")}</Button>
          {save.isSuccess && <span className="text-sm text-ok">{tr("Saved")}</span>}
        </div>
      </form>
    </Card>
  );
}

function People({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["team"], queryFn: () => api<Team>("/team") });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", email: "", role: "operator" });
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [removing, setRemoving] = useState<Team["members"][number] | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["team"] });
  const invite = useMutation({
    mutationFn: (p: typeof f) => api<{ token: string; expiresAt: string }>("/team/invites", "POST", p),
    onSuccess: (r, p) => (refresh(), setOpen(false), setF({ name: "", email: "", role: "operator" }), setLink({ ...r, name: p.name, kind: "invite" })),
  });
  const act = useMutation({ mutationFn: (a: { method: "PATCH" | "DELETE"; url: string; body?: unknown }) => api(a.url, a.method, a.body), onSettled: () => (refresh(), setRemoving(null)) });
  const reset = useMutation({ mutationFn: (m: { userId: string; name: string }) => api<{ token: string; expiresAt: string }>(`/team/${m.userId}/reset-link`, "POST"), onSuccess: (r, m) => setLink({ ...r, name: m.name, kind: "reset" }) });
  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <Loading />;
  const roles = ROLES.filter((r) => r !== "owner" || me.role === "owner");
  const e = fieldsOf(invite.error);
  return (
    <div className="space-y-5">
      <ErrorNote error={act.error ?? reset.error} />
      <Card title={tr("People")} pad={false} actions={<Button variant="primary" onClick={() => (invite.reset(), setOpen(true))}><UserPlus className="h-4 w-4" /> {tr("Add a person")}</Button>}>
        <Table head={[tr("Name"), tr("Role"), tr("Last log-in"), ""]}>
          {q.data.members.map((m) => {
            const locked = m.role === "owner" && me.role !== "owner";
            const self = m.userId === me.user.id;
            return (
              <tr key={m.userId}>
                <Td><div className="font-medium">{m.name}{self && <span className="font-normal text-muted"> ({tr("you")})</span>}</div><div className="text-xs text-muted">{m.email}</div></Td>
                <Td>
                  <Select className="max-w-44" aria-label={tr("Role of {name}", { name: m.name })} disabled={locked || self || act.isPending} value={m.role} onChange={(ev) => act.mutate({ method: "PATCH", url: `/team/${m.userId}`, body: { role: ev.target.value } })}>
                    {(locked || self ? [m.role] : roles).map((r) => <option key={r} value={r}>{label(r)}</option>)}
                  </Select>
                  <div className="mt-1 text-xs text-muted">{roleHelp(m.role)}</div>
                </Td>
                <Td className="text-muted">{m.lastLogin ? date(m.lastLogin) : "—"}</Td>
                <Td right>
                  {!self && !locked && <div className="flex flex-wrap justify-end gap-2"><Button disabled={reset.isPending} onClick={() => reset.mutate(m)}>{tr("New password link")}</Button><Button variant="danger" onClick={() => setRemoving(m)}>{tr("Remove")}</Button></div>}
                </Td>
              </tr>
            );
          })}
        </Table>
      </Card>
      {q.data.pending.length > 0 && (
        <Card title={tr("Invited, not joined yet")} pad={false}>
          <Table head={[tr("Name"), tr("Role"), tr("Link works until"), ""]}>
            {q.data.pending.map((p) => (
              <tr key={p.id}>
                <Td><div className="font-medium">{p.name}</div><div className="text-xs text-muted">{p.email}</div></Td>
                <Td>{label(p.role)}</Td>
                <Td className="num">{date(p.expiresAt)}</Td>
                <Td right><div className="flex flex-wrap justify-end gap-2"><Button disabled={invite.isPending} onClick={() => invite.mutate({ name: p.name, email: p.email, role: p.role })}>{tr("Make a new link")}</Button><Button variant="danger" onClick={() => act.mutate({ method: "DELETE", url: `/team/invites/${p.id}` })}>{tr("Cancel invitation")}</Button></div></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Modal open={open} title={tr("Add a person")} onClose={() => setOpen(false)}>
        <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), invite.mutate(f))}>
          <Field label={tr("Name")} error={e.name}><Input value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} required autoFocus /></Field>
          <Field label={tr("E-mail")} error={e.email}><Input type="email" value={f.email} onChange={(ev) => setF({ ...f, email: ev.target.value })} required /></Field>
          <Field label={tr("Role")} hint={roleHelp(f.role)}><Select value={f.role} onChange={(ev) => setF({ ...f, role: ev.target.value })}>{roles.map((r) => <option key={r} value={r}>{label(r)}</option>)}</Select></Field>
          <p className="text-xs text-muted">{tr("Everyone in the shop can see prices and costs. You get a link to send them; they choose their own password.")}</p>
          {!Object.keys(e).length && <ErrorNote error={invite.error} />}
          <div className="flex justify-end gap-2"><Button onClick={() => setOpen(false)}>{tr("Cancel")}</Button><Button type="submit" variant="primary" disabled={invite.isPending}>{tr("Create the link")}</Button></div>
        </form>
      </Modal>
      <Modal open={!!removing} title={tr("Remove {name}?", { name: removing?.name })} onClose={() => setRemoving(null)}>
        <p className="text-sm">{tr("They are logged out at once and can no longer open this shop. Their past work keeps their name.")}</p>
        <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setRemoving(null)}>{tr("Cancel")}</Button><Button variant="danger" onClick={() => act.mutate({ method: "DELETE", url: `/team/${removing!.userId}` })}>{tr("Remove")}</Button></div>
      </Modal>
      <LinkModal link={link} onClose={() => setLink(null)} />
    </div>
  );
}

function LinkModal({ link, onClose }: { link: LinkInfo | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [link]);
  // After the # so the token is never sent to a server or written in its logs.
  const url = link ? `${window.location.origin}/join#${link.token}` : "";
  return (
    <Modal open={!!link} title={link?.kind === "reset" ? tr("New password link for {name}", { name: link?.name }) : tr("Invitation link for {name}", { name: link?.name })} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>{tr("Send this link to {name} yourself. It works once, until {date}. It is shown only now; you can always make a new one.", { name: link?.name, date: date(link?.expiresAt) })}</p>
        <div className="flex gap-2">
          <Input readOnly value={url} aria-label={tr("Link")} onFocus={(e) => e.target.select()} />
          <Button variant="primary" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}><Copy className="h-4 w-4" /> {copied ? tr("Copied") : tr("Copy")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function PasswordForm() {
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const save = useMutation({ mutationFn: () => api("/auth/password", "POST", { current: f.current, next: f.next }), onSuccess: () => setF({ current: "", next: "", again: "" }) });
  const e = fieldsOf(save.error);
  const differs = f.again !== "" && f.again !== f.next;
  return (
    <Card title={tr("Change my password")} className="max-w-md">
      <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), save.mutate())}>
        <Field label={tr("Current password")} error={e.current}><Input type="password" autoComplete="current-password" value={f.current} onChange={(ev) => setF({ ...f, current: ev.target.value })} required /></Field>
        <Field label={tr("New password")} error={e.next} hint={tr("At least 10 characters.")}><Input type="password" autoComplete="new-password" minLength={10} value={f.next} onChange={(ev) => setF({ ...f, next: ev.target.value })} required /></Field>
        <Field label={tr("New password again")} error={differs ? tr("The two passwords are not the same") : undefined}><Input type="password" autoComplete="new-password" value={f.again} onChange={(ev) => setF({ ...f, again: ev.target.value })} required /></Field>
        {!Object.keys(e).length && <ErrorNote error={save.error} />}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={save.isPending || differs}>{tr("Change password")}</Button>
          {save.isSuccess && <span className="text-sm text-ok">{tr("Password changed. Other devices are logged out.")}</span>}
        </div>
      </form>
    </Card>
  );
}

/** Opened from an invitation or new-password link: choose a password and you are in. */
export function JoinPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const info = useQuery({ queryKey: ["join-link"], queryFn: () => api<{ kind: string; email: string; name: string; orgName: string }>("/auth/link", "POST", { token }), retry: false, staleTime: Infinity });
  const [pw, setPw] = useState("");
  const join = useMutation({ mutationFn: () => api("/auth/join", "POST", { token, password: pw }), onSuccess: () => window.location.replace("/") });
  const e = fieldsOf(join.error);
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <LangSwitch className="absolute right-4 top-4" />
      <div className="w-full max-w-sm space-y-4">
        <Mark className="h-9 w-9" />
        {info.error ? (
          <>
            <h1 className="text-2xl font-semibold">{tr("This link does not work")}</h1>
            <ErrorNote error={info.error} />
            <a href="/" className="text-sm font-medium text-accent hover:underline">{tr("Go to log in")}</a>
          </>
        ) : !info.data ? (
          <Loading />
        ) : (
          <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), join.mutate())}>
            <div>
              <h1 className="text-2xl font-semibold">{info.data.kind === "reset" ? tr("Choose a new password") : tr("Join {shop}", { shop: info.data.orgName })}</h1>
              <p className="mt-1 text-sm text-muted">{tr("Hello {name}. You log in with {email}.", { name: info.data.name, email: info.data.email })}</p>
            </div>
            <input type="hidden" autoComplete="username" value={info.data.email} readOnly />
            <Field label={tr("Password")} error={e.password} hint={tr("At least 10 characters.")}><Input type="password" autoComplete="new-password" minLength={10} value={pw} onChange={(ev) => setPw(ev.target.value)} required autoFocus /></Field>
            {!Object.keys(e).length && <ErrorNote error={join.error} />}
            <Button type="submit" variant="primary" className="w-full" disabled={join.isPending}>{join.isPending ? tr("Please wait…") : tr("Save and log in")}</Button>
          </form>
        )}
      </div>
    </div>
  );
}
