import type { Role } from "@ironline/shared";

/** Who is acting, and for which shop. Every service function receives one. */
export interface Ctx {
  orgId: string;
  userId: string;
  role: Role;
}

/** Values put into a message's {placeholders}. */
export type MessageParams = Record<string, string | number>;

/**
 * An error the user sees. The message is English with {placeholders}; the response also
 * carries the template and its values so the browser can show it in the user's language
 * (apps/web/src/i18n). Put names, numbers and codes in params, never into the template.
 */
export class HttpError extends Error {
  public template: string;
  constructor(
    public status: number,
    public code: string,
    template: string,
    public fields?: Record<string, string>,
    public params?: MessageParams,
  ) {
    super(params ? template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : template);
    this.template = template;
  }
}

export const notFound = (what: string) => new HttpError(404, "not_found", `${what} not found`);
export const conflict = (message: string, params?: MessageParams) => new HttpError(409, "conflict", message, undefined, params);
export const badRequest = (message: string, params?: MessageParams, fields?: Record<string, string>) =>
  new HttpError(400, "invalid", message, fields, params);

/** Roles allowed to change commercial data (quotes, orders, master data). */
export const EDITORS: Role[] = ["owner", "admin", "estimator", "planner"];
export const ADMINS: Role[] = ["owner", "admin"];
/** Roles that make invoices and record payments. */
export const FINANCE: Role[] = ["owner", "admin", "accounting"];

export function requireRole(ctx: Ctx, roles: Role[]) {
  if (!roles.includes(ctx.role)) {
    throw new HttpError(403, "forbidden", "Your role does not allow this action");
  }
}

export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (isoDate: string, days: number) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
