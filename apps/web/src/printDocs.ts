/** Documents to print or save as PDF: the quote for the customer and the job traveler. */
import type { InvoiceDetail, JobDetail, Me, QuoteDetail } from "./api.ts";
import { date, money, moneyIn, num } from "./format.ts";
import { locale, tr, trn } from "./i18n/index.ts";
import { esc } from "./nestFiles.ts";

const lines = (s: string | null | undefined) => esc(s).replace(/\n/g, "<br>");
const CSS = `@page{size:A4;margin:14mm}body{font:12px system-ui,sans-serif;color:#111;margin:0}h1{font-size:22px;margin:0 0 4px}.m{color:#555}.top{display:flex;justify-content:space-between;gap:24px}.g{display:flex;justify-content:space-between;gap:24px;margin-top:22px}.g>div{flex:1}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left;vertical-align:top}th{font-size:11px;color:#555}.r{text-align:right}.tot td{border:0;font-size:15px;font-weight:700}.box{border:1px solid #999;min-width:52px}tr{break-inside:avoid}h2{font-size:14px;margin:20px 0 0}.sign{margin-top:44px;display:flex;gap:40px}.sign div{flex:1;border-top:1px solid #999;padding-top:4px;color:#555}`;

function open(title: string, body: string) {
  const w = window.open("", "_blank", "width=900,height=900");
  if (!w) return;
  w.document.write(`<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

type Address = Partial<Record<"line1" | "line2" | "city" | "region" | "postalCode" | "country", string | null>>;

/** The quote as the customer sees it: no costs, hours or markup. */
export function printQuote(q: QuoteDetail, org: Me["org"], customer: { name: string; billingAddress?: Address | null } | undefined, contact: string | undefined) {
  const a = customer?.billingAddress ?? {};
  const address = [a.line1, a.line2, [a.postalCode, a.city].filter(Boolean).join(" "), a.region, a.country].filter(Boolean).map(esc).join("<br>");
  const title = `${q.number}${q.revision > 0 ? ` r${q.revision}` : ""}`;
  open(title, `<div class="top"><div><b style="font-size:16px">${esc(org.name)}</b><div class="m">${lines(org.address)}${org.phone ? `<br>${esc(org.phone)}` : ""}${org.email ? `<br>${esc(org.email)}` : ""}${org.taxId ? `<br>${esc(org.taxId)}` : ""}</div></div><div class="r"><h1>${esc(tr("Quote {number}", { number: title }))}</h1><div class="m">${esc(date(q.sentAt ?? q.createdAt))}${q.validUntil ? `<br>${esc(tr("Valid until {date}", { date: date(q.validUntil) }))}` : ""}</div></div></div>
<div class="g"><div><div class="m">${esc(tr("For"))}</div><b>${esc(q.customerName)}</b>${contact ? `<br>${esc(contact)}` : ""}${address ? `<br>${address}` : ""}</div><div><div class="m">${esc(tr("Delivery"))}</div>${esc(trn(q.leadTimeDays, "{n} day after your order", "{n} days after your order"))}</div></div>
<table><thead><tr><th>#</th><th>${esc(tr("Description"))}</th><th class="r">${esc(tr("Quantity"))}</th><th class="r">${esc(tr("Unit price"))}</th><th class="r">${esc(tr("Total"))}</th></tr></thead><tbody>${q.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${lines(l.description)}</td><td class="r">${esc(num(l.quantity, 4))}</td><td class="r">${esc(money(l.unitPrice))}</td><td class="r">${esc(money(l.totalPrice))}</td></tr>`).join("")}<tr class="tot"><td colspan="4" class="r">${esc(tr("Total before tax"))}</td><td class="r">${esc(money(q.totalPrice))}</td></tr></tbody></table>
${q.notes ? `<p>${lines(q.notes)}</p>` : ""}${q.terms ? `<h2>${esc(tr("Terms"))}</h2><p>${lines(q.terms)}</p>` : ""}<div class="sign"><div>${esc(tr("Accepted by, date"))}</div><div>${esc(tr("Signature"))}</div></div>`);
}

/** An invoice or credit note, with the details frozen on it when it was issued. */
export function printInvoice(v: InvoiceDetail) {
  const credit = v.kind === "credit";
  const cash = (n: number) => esc(moneyIn(v.currency, n));
  const price = (n: number) => esc(moneyIn(v.currency, n, Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 ? 4 : 2));
  const s = v.seller, b = v.billTo;
  const title = !v.number ? tr("Draft invoice") : credit ? tr("Credit note {number}", { number: v.number }) : tr("Invoice {number}", { number: v.number });
  const sum = (name: string, n: number, cls = "") => `<tr class="${cls}"><td colspan="4" class="r" style="border:0">${esc(name)}</td><td class="r" style="border:0">${cash(n)}</td></tr>`;
  open(v.number ?? title, `${v.number ? "" : `<div style="border:2px solid #b00;color:#b00;padding:6px 10px;margin-bottom:14px;font-weight:700">${esc(tr("Draft: not a valid invoice"))}</div>`}
<div class="top"><div><b style="font-size:16px">${esc(s.name)}</b><div class="m">${[s.address, s.phone, s.email, s.taxId].filter(Boolean).map(lines).join("<br>")}</div></div><div class="r"><h1>${esc(title)}</h1><div class="m">${v.issueDate ? esc(tr("Date: {date}", { date: date(v.issueDate) })) : ""}${credit ? `<br>${esc(tr("Cancels invoice {number}", { number: v.creditOfNumber }))}` : v.dueDate ? `<br><b>${esc(tr("To pay by {date}", { date: date(v.dueDate) }))}</b>` : ""}</div></div></div>
<div class="g"><div><div class="m">${esc(tr("Invoice to"))}</div><b>${esc(b.name)}</b>${b.address ? `<br>${lines(b.address)}` : ""}${b.taxId ? `<br>${esc(b.taxId)}` : ""}</div><div><div class="m">${esc(tr("Our order"))}</div>${esc(v.orderNumber)}${v.customerPo ? `<div class="m" style="margin-top:6px">${esc(tr("Your order"))}</div>${esc(v.customerPo)}` : ""}</div></div>
<table><thead><tr><th>#</th><th>${esc(tr("Description"))}</th><th class="r">${esc(tr("Quantity"))}</th><th class="r">${esc(tr("Unit price"))}</th><th class="r">${esc(tr("Total"))}</th></tr></thead><tbody>${v.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${lines(l.description)}</td><td class="r">${esc(num(l.quantity, 4))}</td><td class="r">${price(l.unitPrice)}</td><td class="r">${cash(l.amount)}</td></tr>`).join("")}
${sum(tr("Total before tax"), v.subtotal)}${sum(tr("Tax {pct} %", { pct: num(v.taxRate, 4) }), v.tax)}${sum(credit ? tr("Total credited") : tr("Total to pay"), v.total, "tot")}${!credit && v.paid > 0 && v.balance >= 0 ? sum(tr("Already paid"), -v.paid) + sum(tr("Still to pay"), v.balance, "tot") : ""}</tbody></table>
${v.notes ? `<p>${credit ? `<b>${esc(tr("Reason"))}:</b> ` : ""}${lines(v.notes)}</p>` : ""}${!credit && s.paymentInfo ? `<h2>${esc(tr("How to pay"))}</h2><p>${lines(s.paymentInfo)}</p>` : ""}${s.footer ? `<p class="m" style="margin-top:28px;font-size:10px">${lines(s.footer)}</p>` : ""}`);
}

/** The paper that follows the job: steps in order with room to write counts, and the material to pick. */
export function printTraveler(j: JobDetail) {
  const part = j.part ? `${j.part.partNumber} ${tr("rev {rev}", { rev: j.part.revision })}` : "";
  open(j.number, `<div class="top"><div><h1>${esc(tr("Job {number}", { number: j.number }))}</h1><b style="font-size:15px">${esc(part)}</b><br>${esc(j.part?.name ?? j.description)}</div><div class="r"><b style="font-size:18px">${esc(tr("Qty {n}", { n: num(j.quantity, 4) }))}</b><br>${esc(tr("Due {date}", { date: date(j.dueDate) }))}<div class="m">${esc(j.customerName ?? tr("Stock"))}${j.customerPo ? ` · ${esc(j.customerPo)}` : ""}</div></div></div>
${j.notes ? `<p><b>${esc(tr("Note"))}:</b> ${lines(j.notes)}</p>` : ""}
<h2>${esc(tr("Steps"))}</h2><table><thead><tr><th>#</th><th>${esc(tr("Work center"))}</th><th>${esc(tr("Instructions"))}</th><th class="r">${esc(tr("Setup"))}</th><th class="r">${esc(tr("Run"))}</th><th>${esc(tr("Good"))}</th><th>${esc(tr("Scrap"))}</th><th>${esc(tr("By, date"))}</th></tr></thead><tbody>${j.operations.map((o) => `<tr><td>${o.sequence}</td><td>${esc(o.workCenterName ?? o.workCenterCode ?? "")}</td><td>${lines(o.description)}</td><td class="r">${esc(num(o.setupHours, 2))} h</td><td class="r">${esc(num(o.runHoursPerUnit * j.quantity, 2))} h</td><td class="box"></td><td class="box"></td><td class="box"></td></tr>`).join("")}</tbody></table>
${j.materials.length ? `<h2>${esc(tr("Material"))}</h2><table><thead><tr><th>${esc(tr("Description"))}</th><th class="r">${esc(tr("Needed"))}</th><th class="r">${esc(tr("Picked"))}</th><th>${esc(tr("Lot"))}</th></tr></thead><tbody>${j.materials.map((m) => `<tr><td>${esc(m.description)}</td><td class="r">${esc(num(m.quantityRequired, 4))} ${esc(m.uom ?? "")}</td><td class="r">${m.quantityIssued ? esc(num(m.quantityIssued, 4)) : ""}</td><td class="box"></td></tr>`).join("")}</tbody></table>` : ""}`);
}
