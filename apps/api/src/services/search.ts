import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import type { Ctx } from "../ctx.ts";
import { like } from "./common.ts";
import { seesInvoices } from "./invoices.ts";

export type SearchHit = {
  kind: "customer" | "item" | "quote" | "sales_order" | "job" | "invoice" | "vendor" | "purchase_order" | "work_center";
  id: string;
  title: string;
  sub: string | null;
};

const ACCENTS = "àáâãäåçèéêëìíîïñòóôõöùúûüýÿ";
const PLAIN = "aaaaaaceeeeiiiinooooouuuuyy";
/** Lower case without accents, the same way for what is typed and what is stored. */
const plain = (s: string) => [...s.toLowerCase()].map((c) => PLAIN[ACCENTS.indexOf(c)] ?? c).join("");
const plainSql = (x: SQL) => sql`translate(lower(${x}), ${ACCENTS}, ${PLAIN})`;
const squash = (s: string) => s.replace(/[^a-z0-9]/g, "");

/**
 * One search box across customers, parts, quotes, orders, jobs, invoices, vendors, purchase orders
 * and work centers (top 5 of each). Every word must be found, in any order; accents, capitals and
 * the dashes or spaces inside a number do not matter ("lb001" finds LB-001).
 */
export async function search(db: Db, ctx: Ctx, q: string): Promise<SearchHit[]> {
  const term = plain(q.trim());
  if (term.length < 2) return [];
  const words = term.split(/\s+/).slice(0, 8);
  const whole = squash(term);
  /** Does this row match? The fields are kept apart by "|" so a number never runs into the next one. */
  const hit = (...fields: SQL[]) => {
    const text = plainSql(sql`concat_ws('|', ${sql.join(fields, sql`, `)})`);
    const tight = sql`regexp_replace(${text}, '[^a-z0-9|]', '', 'g')`;
    const each = sql.join(
      words.map((w) => (squash(w).length >= 2 ? sql`(${text} like ${like(w)} or ${tight} like ${like(squash(w))})` : sql`${text} like ${like(w)}`)),
      sql` and `,
    );
    return whole.length >= 2 ? sql`((${each}) or ${tight} like ${like(whole)})` : sql`(${each})`;
  };
  /** The exact number or name first, then those that start with it, then the rest. */
  const best = (field: SQL) => {
    const tight = sql`regexp_replace(${plainSql(field)}, '[^a-z0-9]', '', 'g')`;
    return whole ? sql`case when ${tight} = ${whole} then 0 when ${tight} like ${`${whole}%`} then 1 else 2 end` : sql`(select 2)`;
  };
  const org = ctx.orgId;
  const res = await db.execute<SearchHit>(sql`
    (select 'customer' as kind, id, name as title, code as sub from customers
      where org_id = ${org} and ${hit(sql`name`, sql`code`)} order by ${best(sql`name`)}, name limit 5)
    union all
    (select 'item', id, part_number || ' rev ' || revision, description from items
      where org_id = ${org} and ${hit(sql`part_number`, sql`description`)} order by ${best(sql`part_number`)}, part_number limit 5)
    union all
    (select 'quote', q.id, q.number, c.name from quotes q join customers c on c.id = q.customer_id
      where q.org_id = ${org} and ${hit(sql`q.number`, sql`c.name`)} order by ${best(sql`q.number`)}, q.created_at desc limit 5)
    union all
    (select 'sales_order', s.id, s.number, c.name || coalesce(' · PO ' || s.customer_po, '') from sales_orders s join customers c on c.id = s.customer_id
      where s.org_id = ${org} and ${hit(sql`s.number`, sql`c.name`, sql`s.customer_po`)} order by ${best(sql`s.number`)}, s.created_at desc limit 5)
    union all
    (select 'job', j.id, j.number, concat_ws(' · ', i.part_number, j.description) from jobs j left join items i on i.id = j.item_id
      where j.org_id = ${org} and ${hit(sql`j.number`, sql`i.part_number`, sql`j.description`)} order by ${best(sql`j.number`)}, j.created_at desc limit 5)
    ${seesInvoices(ctx) ? sql`union all
    (select 'invoice', v.id, v.number, c.name from invoices v join customers c on c.id = v.customer_id
      where v.org_id = ${org} and v.number is not null and ${hit(sql`v.number`, sql`c.name`)} order by ${best(sql`v.number`)}, v.created_at desc limit 5)` : sql``}
    union all
    (select 'vendor', id, name, email from vendors
      where org_id = ${org} and ${hit(sql`name`, sql`email`)} order by ${best(sql`name`)}, name limit 5)
    union all
    (select 'purchase_order', p.id, p.number, v.name from purchase_orders p join vendors v on v.id = p.vendor_id
      where p.org_id = ${org} and ${hit(sql`p.number`, sql`v.name`)} order by ${best(sql`p.number`)}, p.created_at desc limit 5)
    union all
    (select 'work_center', id, code, name from work_centers
      where org_id = ${org} and ${hit(sql`code`, sql`name`)} order by ${best(sql`code`)}, code limit 5)`);
  return res.rows;
}
