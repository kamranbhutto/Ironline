import { locale, trStatus } from "./i18n/index.ts";

let currency = "USD";
export const setCurrency = (c: string) => {
  currency = c;
};

export const money = (n: number | null | undefined, digits = 2) =>
  n == null
    ? "—"
    : new Intl.NumberFormat(locale(), { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

const upTo4 = (cur: string, n: number) => new Intl.NumberFormat(locale(), { style: "currency", currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);

/** The price of one piece, with every decimal it has: 12.50, but 0.026 and not 0.03. */
export const unitPrice = (n: number | null | undefined, cur = currency) => (n == null ? "—" : upTo4(cur, n));

/** The cost of one piece: to the cent, with more decimals only below 1.00. */
export const unitCost = (n: number | null | undefined) => (n != null && Math.abs(n) < 1 ? upTo4(currency, n) : money(n));

/** An amount in a given currency: an issued invoice keeps the one it was made in. */
export const moneyIn = (cur: string, n: number, digits = 2) => new Intl.NumberFormat(locale(), { style: "currency", currency: cur, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export const num = (n: number | null | undefined, digits = 2) =>
  n == null ? "—" : new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(n);

export const date = (s: string | null | undefined) => {
  if (!s) return "—";
  const d = new Date(s.length === 10 ? `${s}T00:00:00` : s);
  return d.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
};

/** Today's date in the viewer's own time zone, as YYYY-MM-DD. */
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const isPast = (isoDate: string | null | undefined) => !!isoDate && isoDate < todayIso();

/** A status or kind code as a label in the chosen language: "in_production" → "In production". */
export const label = (status: string) => trStatus(status);
