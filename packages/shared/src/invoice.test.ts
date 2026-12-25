import { expect, it } from "vitest";
import { invoiceTotals, lineAmount } from "./invoice.ts";

it("adds up the printed line amounts, then the tax", () => {
  // Three lines of 0.335 print as 0.34 each: the total must be what the customer adds up.
  const lines = [1, 1, 1].map(() => ({ quantity: 1, unitPrice: 0.335 }));
  expect(lineAmount(lines[0]!)).toBe(0.34);
  expect(invoiceTotals(lines, 20)).toEqual({ subtotal: 1.02, tax: 0.2, total: 1.22 });
  expect(invoiceTotals([{ quantity: 3, unitPrice: 33.33 }], 14.975)).toEqual({ subtotal: 99.99, tax: 14.97, total: 114.96 });
  expect(invoiceTotals([{ quantity: 10, unitPrice: 12.5 }, { quantity: 1, unitPrice: -25 }], 0)).toEqual({ subtotal: 100, tax: 0, total: 100 });
  expect(invoiceTotals([], 20)).toEqual({ subtotal: 0, tax: 0, total: 0 });
});
