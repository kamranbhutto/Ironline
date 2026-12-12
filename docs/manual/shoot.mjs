#!/usr/bin/env node
/**
 * Screenshots for the user manual, in English or French, from the local demo shop.
 * Only looks and opens dialogs; never saves, so the demo data is not changed.
 *
 *   PLAYWRIGHT=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
 *   DEMO_PASSWORD=… node docs/manual/shoot.mjs en|fr <output folder>
 *
 * Needs the local app on 127.0.0.1:5180 / 4100 with the demo data (npm run db:seed).
 */
import { parse } from "@babel/parser";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [lang = "en", out = `manual-shots/${lang}`] = process.argv.slice(2);
const { chromium } = await import(process.env.PLAYWRIGHT);
const BASE = "http://127.0.0.1:5180";
const ROOT = new URL("../../", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

// French text for a button or label, from the same dictionaries the app uses.
const FR = new Map();
const frDir = join(ROOT, "apps/web/src/i18n/fr");
for (const f of readdirSync(frDir).filter((f) => f.endsWith(".ts"))) {
  const ast = parse(readFileSync(join(frDir, f), "utf8"), { sourceType: "module", plugins: ["typescript"] });
  const walk = (n) => {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "ObjectProperty" && n.value.type === "StringLiteral") FR.set(n.key.value ?? n.key.name, n.value.value);
    for (const k of Object.keys(n)) if (k !== "loc") { const v = n[k]; Array.isArray(v) ? v.forEach(walk) : v && typeof v.type === "string" && walk(v); }
  };
  walk(ast.program);
}
const T = (en) => (lang === "fr" ? FR.get(en) ?? en : en);

// Record ids of the demo shop, looked up by number so the script keeps working after a re-seed.
const DB = process.env.DATABASE_URL ?? "postgresql:///ironline_dev?host=/var/run/postgresql";
const one = (sql) => execFileSync("psql", [DB, "-Atc", sql], { encoding: "utf8" }).trim().split("\n")[0];
const org = one("select o.id from organizations o join memberships m on m.org_id = o.id join users u on u.id = m.user_id where u.email = 'demo@ironline.local'");
const id = (table, col, val) => one(`select id from ${table} where org_id = '${org}' and ${col} = '${val}'`);
const ids = {
  part: id("items", "part_number", "DMW-1040"),
  customer: id("customers", "name", "Northwind Robotics"),
  quote: id("quotes", "number", "Q-00003"),
  quote2: id("quotes", "number", "Q-00002"),
  order: id("sales_orders", "number", "SO-00001"),
  job: id("jobs", "number", "J-00008"),
  po: one(`select id from purchase_orders where org_id = '${org}' order by number limit 1`),
  cover: id("items", "part_number", "DMW-2210"),
  sheet: id("items", "part_number", "SS304-16GA"),
  laser: id("work_centers", "code", "LASER"),
  nest: one(`select id from nests where org_id = '${org}' and status = 'planned' order by number desc limit 1`),
  firstOp: one(`select o.id from job_operations o join jobs j on j.id = o.job_id where j.org_id = '${org}' and j.number = 'J-00008-1' order by o.sequence limit 1`),
};

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-angle=swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: "light" });
await context.addInitScript((l) => {
  // Empty frames (about:blank) have no storage.
  if (!window.localStorage) return;
  localStorage.setItem("ironline-lang", l);
  localStorage.setItem("ironline-theme", "light");
}, lang);
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const shot = async (name, opts = {}) => {
  await page.waitForTimeout(opts.wait ?? 900);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: !!opts.full });
  console.log("shot", name);
};
const step = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    console.log("FAILED", name, String(e.message).split("\n")[0]);
  }
};
const go = async (path) => {
  await page.goto(BASE + path);
  await page.waitForLoadState("networkidle").catch(() => {});
};
const closeDialog = () => page.keyboard.press("Escape");

await step("login", async () => {
  await go("/");
  await shot("01-login");
  await page.getByLabel(T("E-mail")).fill("demo@ironline.local");
  await page.getByLabel(new RegExp(`^${T("Password")}`)).fill(process.env.DEMO_PASSWORD);
  await page.getByRole("button", { name: T("Log in"), exact: true }).last().click();
  await page.getByRole("link", { name: T("Home"), exact: true }).first().waitFor();
});

await step("home", async () => { await go("/"); await shot("02-home"); });
await step("work centers", async () => {
  await go("/work-centers");
  await shot("03-work-centers");
  await page.getByRole("button", { name: T("Add work center") }).first().click();
  await shot("04-work-center-dialog");
  await closeDialog();
});
await step("parts", async () => { await go("/items"); await shot("05-parts"); });
await step("new part", async () => { await go("/items/new"); await shot("06-new-part"); });
await step("part", async () => {
  await go(`/items/${ids.part}`);
  await shot("07-part");
  await page.getByRole("button", { name: new RegExp(`^${T("Edit")}`) }).first().click();
  await page.locator("[aria-label]").first().waitFor();
  const chip = page.getByRole("button", { name: /SAW|LATHE/ }).first();
  await chip.click().catch(() => {});
  await shot("08-part-routing");
});
await step("customers", async () => {
  await go("/customers");
  await shot("09-customers");
  await go(`/customers/${ids.customer}`);
  await shot("10-customer");
});
await step("quotes", async () => {
  await go("/quotes");
  await shot("11-quotes");
  await go(`/quotes/${ids.quote}`);
  await shot("12-quote", { full: true });
  // A quote with bought components, in a taller window so the whole calculation shows.
  await page.setViewportSize({ width: 1440, height: 1500 });
  await go(`/quotes/${ids.quote2}`);
  await page.getByText(T("Delivery date"), { exact: true }).click();
  await page.waitForTimeout(1500);
  await shot("12b-quote-delivery");
  await page.setViewportSize({ width: 1440, height: 900 });
});
await step("orders", async () => {
  await go("/sales-orders");
  await shot("13-orders");
  await go(`/sales-orders/${ids.order}`);
  await shot("14-order");
  await go("/shipping");
  await shot("15-shipping");
});
await step("jobs", async () => {
  await go("/jobs");
  await shot("16-jobs");
  await go(`/jobs/${ids.job}`);
  await shot("17-job", { full: true });
});
await step("floor", async () => {
  await go("/floor");
  await shot("18-floor");
  await go(`/floor/op/${ids.firstOp}`);
  await shot("19-operator", { wait: 1500 });
  await go("/floor/board");
  await shot("20-board", { wait: 1500 });
});
await step("quality", async () => { await go("/quality"); await shot("21-quality"); });
await step("inventory", async () => {
  await go("/inventory");
  await shot("22-inventory");
  await go("/inventory/stock-take");
  await shot("23-stock-take");
});
await step("purchasing", async () => {
  await go("/purchasing");
  await shot("24-purchasing");
  if (ids.po) { await go(`/purchasing/orders/${ids.po}`); await shot("25-purchase-order"); }
});
await step("nesting", async () => {
  await go(`/items/${ids.cover}?tab=sheet`);
  await shot("29-part-flat", { wait: 1500 });
  if (ids.nest) { await go(`/nesting/${ids.nest}`); await shot("30-nest", { wait: 1500 }); }
  await go(`/nesting/new?itemId=${ids.sheet}&workCenterId=${ids.laser}`);
  await shot("31-nest-new", { wait: 3000 });
});
await step("packaging", async () => {
  await go("/packaging");
  await shot("26-packaging");
  await go(`/packaging/studio?item=${ids.part}`);
  await shot("27-packing-studio", { wait: 4000 });
});
await step("reports", async () => { await go("/reports"); await shot("28-reports"); });

if (errors.length) console.log("page errors:", errors);
await browser.close();
