# Ironline ERP — Development roadmap

Every module ships as: database migration → service functions with business rules →
API routes → web pages → automated tests. A phase is done when its workflow runs end to
end in the browser and the tests pass.

## Phase 1 — Foundation and the order spine
1. Monorepo, database migrations, test setup, dev scripts. 
2. Sign-up (new shop + owner), log-in, sessions, roles, app shell with navigation, light/dark theme.
3. CRM: customers and contacts.
4. Work centers with rates; items with routing and BOM.
5. Quoting with operations, materials, outside services, markup and live cost breakdown.
6. Quote → sales order conversion; sales orders.
7. Sales order line → job with operations and materials copied over; job list and job page.
8. Audit events and per-org document numbering.

## Phase 2 — Running the shop
9. Inventory ledger, locations, lots; issue material to jobs; finished goods.
10. Shop-floor kiosk: start/stop labor, quantities, scrap; live job costing (estimate vs actual).
11. Purchasing: vendors, POs (materials and outside services), receiving with lots.
12. Quality: inspections, NCRs, dispositions, CAPA, certificates.
13. Shipping: packing slips, shipments, partial shipments; invoicing and payments.
14. Planning (MRP suggestions) and finite-capacity scheduling board; grouped work.
15. Dashboards and report builder; PDF quotes/travelers/invoices; e-mail sending.
16. Row-level security, user invitations, password reset, shop switcher for users in
    several shops (log-in currently picks one), shared rate limiting (Postgres/Redis
    instead of in memory; set `trustProxy` only behind a known proxy; off in tests).

## Phase 3 — Intelligence and depth
17. AI assistant: read-only tools, then confirmed drafting actions (RFQ → quote, drawing → routing).
18. Capable-to-promise dates on quotes; schedule what-ifs.
19. Revision control and approvals; custom fields; attachments and drawing viewer.
20. Kiosk badge login, tablet layout, offline-tolerant labor entry.

## Phase 4 — Commercial SaaS
21. Billing and subscription plans, trial sign-up, org admin console.
22. Public API with keys, webhooks; QuickBooks/Xero sync; CSV import of master data.
23. Customer portal (view quotes, accept, order status, documents).
24. SSO, data export, backups, monitoring, multi-region hosting.

## Status
See the bottom of `README.md` for what is built so far.

## Order of work after the first pilot (Dec 2026)

1. ~~Invoicing from shipments, with tax and payments recorded~~ — done 2026-12-25. Later: part
   credit notes, deposits, one invoice for several orders.
2. E-mail: send quotes, purchase orders and invitation links from the app.
3. Non-conformance reports; failed inspections hold the last step and shipping.
4. Costs hidden from operators (today every role can see prices).
5. True-shape nesting and import of the laser software's own nest.

## Links still to build

Found by checking every action in the API against the other sections (Dec 2026). Fixed in the
same round: a cancelled, shipped or closed order takes no new or released jobs; a partly
received purchase order can be closed short. Still to do, most likely to be hit first:

1. **Failed inspections block nothing.** Rule: an open failure, or a piece still to inspect,
   holds the last step and shipping until someone decides (rework, scrap, accept by concession).
2. **Cancelling an order or job leaves loose ends.** Rule: cancel goes down the whole piece-job
   tree, stops running work first, and returns picked material to stock.
3. **A work center or part with open work can be made inactive.** Rule: refuse while open
   steps, jobs, purchase orders or stock remain; inactive ones can't be used on new documents.
4. ~~Shop-floor counts have no limit~~ — done 2026-12-25.
5. ~~The server lets a step be completed out of order~~ — done 2026-12-25.
6. **A stock take overwrites movements made after the sheet was printed.** Rule: refuse
   those lots or ask.
7. **A completed job can be reopened after its parts shipped.** Rule: no reopening after
   shipping or close; reopening a piece job takes its stock back out.
8. ~~Saving a remnant makes the job need that material again~~ — done 2026-12-25.
9. **Closed and cancelled jobs can still be changed** (returns, remnants, rework, readings, due
   date). Rule: read-only except notes and files.
10. **Stock can be adjusted below what released jobs hold, with no warning.** Rule: name the
    jobs that will go short and ask for a note.

Nesting (built Dec 2026, bounding-box layout) — next steps:
- Import the nest from the laser's own nesting software (sheets, run time, picture) instead of
  the bounding-box layout, keeping the same stock and job links.
- True-shape layout (parts in each other's concave areas and holes), grain direction per part,
  common-line cutting, cut time from cut length and pierces per material and thickness.
- Remnant shapes other than the end strip (L-shaped left-overs).

Not built yet, so nothing to check: hold status on jobs, lots and orders.
Also: opening some read-only screens finishes timed-out steps; that work should move to a
background job.
