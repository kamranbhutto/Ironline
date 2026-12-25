import { round } from "./pricing.ts";

/** What one invoice line comes to: to the cent, like it is printed. */
export const lineAmount = (l: { quantity: number; unitPrice: number }) => round(l.quantity * l.unitPrice, 2);

/** An invoice's totals: the printed line amounts added up, then tax on that sum. */
export function invoiceTotals(lines: { quantity: number; unitPrice: number }[], taxRate: number) {
  const subtotal = round(lines.reduce((a, l) => a + lineAmount(l), 0), 2);
  const tax = round((subtotal * taxRate) / 100, 2);
  return { subtotal, tax, total: round(subtotal + tax, 2) };
}

export const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "check", "other"] as const;
