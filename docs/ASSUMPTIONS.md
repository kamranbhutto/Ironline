# Ironline ERP — Assumptions

Decisions made without asking, so work could continue. Change any of them and the design
adapts.

1. **Product:** a multi-tenant SaaS sold to many shops (not a single in-house system).
2. **Name:** "Ironline" is a working name. Check trademarks before launch; it is set in
   one place (`packages/shared/src/brand.ts`).
3. **Target customers:** job shops and contract manufacturers — CNC machining, sheet metal,
   fabrication, light assembly — mostly make-to-order with some make-to-stock.
4. **Units and currency:** each organization picks one currency (default USD) and works in
   metric or imperial; multi-currency comes later.
5. **Costing method:** standard estimate at quote time, actual cost from logged labor ×
   rates plus material at receipt cost, drawn from lots oldest first (FIFO). Material
   picked beyond the stock on hand is costed at the job's material unit cost.
6. **Accounting:** Ironline handles invoices and AR; the general ledger stays in the
   customer's accounting system (sync in phase 4).
7. **Competitor research:** Fulcrum's public website, YouTube channel titles and public
   click-through product demos were studied (`docs/research/`), paraphrased, along with
   screenshots and screen recordings the user supplied, as workflow references only. No source code, private documentation, UI
   designs, text or API object models were copied; layouts, components, names and data
   model are our own, based on standard manufacturing ERP practice.
8. **Hosting:** any Linux server with Node.js and PostgreSQL; development on this laptop.
9. **AI provider:** a hosted large-language-model API with tool use, behind our own assistant name; the provider can be swapped.
10. **Quality balloons are placed by hand.** Clicking on the drawing places a balloon; the
    app does not read dimensions or GD&T from the drawing. Automatic ballooning would need
    reliable PDF/vector text extraction and is left for later.
11. **Balloons link to routing steps by step number** (10, 20, 30…), because routing rows
    are rewritten when a part is saved. If the routing is reordered, check the plan's steps.
    A balloon with no step, or a step the job does not have, is checked at the job's last
    operation.
12. **Each job keeps a copy of the plan** made when the job is created. Later plan edits do
    not change existing jobs. A job made before its part had a plan can take the plan from
    its Quality tab, until the first reading is saved; after that the job's plan is locked.
13. **Sampling:** "first + every N" checks piece 1 and pieces N, 2N, 3N… Pieces are
    numbered 1 to the job quantity; operators pick the piece number they are measuring.
14. **Pass/fail is decided by the server** from the job's copy of the limits (inclusive).
    Notes and visual checks are pass/fail chosen by the operator.
15. **Cpk** uses the sample standard deviation of all readings for a balloon on that job
    and the nearer limit; it is shown only with two or more differing readings.
16. **The inspection report** is our own first-article report layout. It is not presented
    as compliant with any customer or industry form standard.
17. **Title-block tolerances** (X ±0.5, X.X ±0.25, X.XX ±0.1, X.XXX ±0.005, angles ±0.5) are
    fixed defaults for now; a per-shop setting comes later.
18. **Material is picked from stock only** (changed after client testing, see #50). Picks take
    the oldest lots of the item first, and only for a released job. A catalogue material
    cannot be picked beyond the stock on hand: receive or buy it first. A free-text material
    (no part number) is not a stock item and is recorded as an untracked pick. Lots never go
    below zero. Untracked picks made before this change stay in the history.
19. **Returns go back where they came from:** into the lots that job line drew from, newest
    first; anything left is an untracked return that does not add stock.
20. **Remnants** come off the job's picked quantity and become a new lot that keeps the
    parent lot's cost, heat number, supplier and certificate. Size is free text; quantity is
    in the material's own unit (e.g. inches of bar, square feet of sheet). The remnant takes
    the details of the newest lot the job line drew from; if a job mixed lots, check the heat
    number on the remnant.
21. **Receiving does not change a part's standard cost** (quotes keep using it). Lot cost is
    used for inventory value and job actual cost.
22. **Stock take uses CSV, not Excel files.** Rows are matched by lot id; a lot whose
    quantity moved after the sheet was downloaded is flagged before saving.
23. **Moves are whole-lot moves.** Splitting part of a lot to another location comes later.
24. **On order** on the Inventory page is what is still to arrive on draft, sent and partly
    received purchase orders.
25. **Buying plan buckets (our own definitions):** "To buy" = the plan says buy more than 0;
    "Can't arrive in time" = stock runs out before an order placed today would arrive (today +
    the primary vendor's lead time); "Urgent" = runs out within 7 days, or an urgent (priority
    90) job is short; "Covered" = nothing to buy up to the chosen date.
26. **To buy** = minimum on hand (reorder point) − (on hand + on order − job demand up to the
    date), never below 0, raised to the vendor's minimum order (or the item's reorder
    quantity). Jobs with no due date count as needed now.
27. **Draft orders count as on order**, so the plan does not recommend the same purchase twice;
    the plan names the draft. Cancelling a draft brings the recommendation back.
28. **Only bought items and raw materials** are planned; made parts are not bought.
29. **Receiving:** only sent or partly received orders can be received; each catalogue line
    becomes a new lot at the order line's price with the vendor as supplier. Receiving more
    than ordered is refused (raise the order first). Free-text lines are counted but not
    stocked. An order with anything received cannot be cancelled.
30. **No emailing yet:** "Mark as sent" only changes the status; print or save the PDF and
    send it yourself. Vendor units of measure (buying in sheets, stocking in sq ft) come later.
31. **A receipt with no location** goes where the item's latest lot is kept, else the first
    location.
32. **Reports read fixed datasets**, not free SQL: each dataset is a read-only query limited to
    the user's shop; grouping and totals are done in the browser (up to 20,000 rows).
33. **Reports are shared** by everyone in the shop; viewers can open but not save or delete.
34. **Piece jobs** are made for every made-in-house part in a job's materials, numbered after
    the assembly job, due the same day, same priority. A part that contains itself is skipped.
35. **The whole assembly waits for all its pieces** (no partial start with some pieces).
36. **Standard cost of made parts** spreads setup over a batch of 10 pieces, the same basis as
    the part page's cost per piece; it updates when the part or a piece is saved, not when a
    work-center rate changes (run db:recost then).
37. **Packing works on the part's bounding box** (length × width × height) with the six
    straight turns. That is exact for box-like parts and a safe (low) count for odd shapes.
38. **Packing units are millimetres and kilograms**, stored on the part; a 3D model's units
    are read as millimetres (the viewer does the same).
39. **Carton price** for made-to-size cartons = board area of a regular slotted carton blank
    (2L + 2W + 35 mm glue flap) × (H + W) × board price per m², plus 0.35 converting cost.
    Board grades, prices and weights are typical starting values in `packing.ts`.
40. **Carton stacking strength** uses the McKee short formula (5.87 × ECT × √(caliper ×
    perimeter)) with a safety factor of 5 by default; totes and crates are not strength-checked.
41. **Returnable payback** assumes 250 working days a year and 10% spare containers; freight is
    included on both sides of the comparison.
42. **The starter packaging library** is added the first time a shop opens Packaging; its
    prices are placeholders.
43. **One person can run several jobs at once** (for example a cutter and an injection
    press). Each timer costs its own work center's rate; starting a timer only replaces the
    same person's timer on that same operation (setup → run). The operator screen lists the
    person's other running jobs.
44. **What happens at the planned time is set per work center**: keep running (default),
    stop the timer, or finish the step. Setup timers stop at the planned setup time; run,
    labor and machine timers at run hours per piece × job quantity, counting everyone's time
    on that step. "Finish the step" counts the rest of the job's pieces good and readies the
    next step. The server checks every 15 seconds and whenever a floor screen loads, and ends
    the timer at the exact moment the plan ran out.
45. **No work starts on a job's first step until its material is picked**: every raw-material
    line fully picked (the same rule as the board's "Material not picked" mark). Setup, labor
    and machine timers are all blocked; later steps are not checked again. Outside services do
    not need picking.
46. **Shipping does not take finished parts out of stock**: a job made for an order goes
    straight to the customer, so only the order's shipped quantities change. Invoicing is not
    built yet.
47. **Packaging on a quote is per part and excludes freight**: the packing study saves the box,
    inner packing and pallet share apart from freight, and only the packaging part goes on the
    quote (freight is usually charged separately, as the default terms say). Studies saved before
    this change only have the total, which includes freight; re-save the study to split it.
    Packaging is added to cost before markup.
48. **Run time per piece is typed in seconds or minutes** and kept as hours with 8 decimals, so
    short cycles (injection moulding, punching) stay exact. Times saved before this change
    were rounded to 4 decimals of an hour (12 s became 11.88 s); re-type them on the part to
    make them exact. Jobs already created keep the time they were made with.
49. **Two languages, English and French (France).** Each person picks the language with the
    switch in the top bar or on the log-in page; the choice is kept in that browser (it is not
    stored on the account). The French is standard France French, also read in Morocco; the shop
    words are listed in apps/web/src/i18n/GLOSSARY.md. Only the app's own text is translated:
    what people type (part descriptions, names, notes, quote terms already saved, report names)
    stays as typed. A new quote's default terms follow the language of the person creating it.
    Server messages are sent as English templates with their values and shown in the reader's
    language. Numbers and dates follow the language (1 234,50 in French); the currency stays the
    shop's currency.
50. **The sections check each other** (client feedback, Dec 2026: "how can I ship something
    that I don't have the material to produce").
    - Shipping: a line can ship only the good parts its finished jobs made, minus what has
      already shipped. The Ship button is off until something is made.
    - Jobs: "complete" needs every step finished on the shop floor; the good parts of the last
      step are what was made. There is no "complete with steps still open" any more.
    - Material: the first step cannot start until the material is picked (#18), and it can only
      be picked from stock. The job page shows what is short, what is on order, and links to the
      buying plan and to receiving stock; the order line shows "material short" on its job.
    - Releasing a job with material short is allowed (the material may arrive before the work
      reaches it); the warning stays on the job and the order until the stock is there.
    - Parts made short (scrap) keep the order "in production" (not "ready to ship"); the line
      shows the missing quantity and a button that makes a new job for exactly those parts
      (see #51). What was made can still ship meanwhile.
51. **Material is reserved in release order.** A job on the floor (released or in progress)
    keeps what it still has to pick of each stock material. Jobs are served in the order they
    were released (then by job number); a planned job comes after every job on the floor.
    A pick is refused when it would take stock kept for a job released earlier; the job page,
    the order line and the operator screen say how much is kept and for which job. Putting a
    job back to planned gives up its place. Priority does not change the order yet: to let
    an urgent job go first, release it first. Jobs released before this change are ordered by
    their release in the history.
    - Missing parts: a new job for an order line is allowed only for the parts nobody is
      making (ordered − made by finished jobs − still to come from open jobs). It copies the
      line's operations and materials for that quantity.

52. **A purchase order line is not received before its due date without a note** (client
    feedback, Dec 2026: a PO with a 30-day lead time was received the day it was made). The
    receive window shows "not due yet" and asks the receiver to confirm the goods are really
    here and say why (delivery note number, vendor message). The server refuses otherwise, and
    the note is shown on the purchase order. It is not a hard block because vendors do ship early;
    a hard block would push people to fake dates. Lines with no due date are not checked.
53. **Delivery promise (capable to promise).** Every quote has a "Delivery date" tab, and the
    Win dialog uses it: when could the order ship if won today?
    - Content: what the job would contain, the same way the job is built: the quote line's
      steps and materials, else the part's routing and bill of materials. Pieces made in house
      are planned as their own jobs before the assembly.
    - Material: the new order comes after every open job (planned ones too). Free stock = on
      hand − what open jobs still have to pick; then open purchase orders by due date; what is
      still missing is bought today from the main vendor and arrives after its lead time
      (at least the vendor's minimum order). Lines of one quote share the same stock.
    - Shop: each step waits for its work center's current queue (hours left on open jobs ÷
      hours a day), Monday to Friday, steps in order, lines of one quote one after another.
      Outside work centers are not planned by capacity. Holidays and shifts are not modelled.
    - One working day is kept at the end to inspect and pack.
    - What could not be checked is listed, never guessed: a material with no vendor lead time,
      free-text materials, lines with no steps, and purchase orders it counts on that are not
      sent yet, have no due date or are already late. The date can then be too early.
    - If the calculation itself fails, the quote can still be won with the quoted date; the
      order log says the date was not calculated.
    - On Win the user chooses: the calculated date (each line its own), the quoted lead time
      (shown in red when earlier than the shop can do), or another date. The calculation is
      kept in the order's log with what must be bought. The quote's lead time is not changed
      silently: "Use N days on the quote" does it on purpose.
    - It is a promise, not a reservation: two quotes calculated the same day both see the same
      free stock and queues until one is won and its jobs exist.
54. **Orders that are cancelled, shipped or closed take no new work**: no new job, no
    release, no "make the missing parts". Piece jobs follow their assembly's order.
55. **Close short** a partly received purchase order when the vendor will not deliver the
    rest. It is marked received, the history keeps what was not delivered and why, and the
    rest no longer counts as on the way (buying plan, stock "on order", delivery dates).
56. **Nesting lays parts out by their bounding box** (plus the gap between parts, turned 90°
    when that fits better), packed from the left end of the sheet so the left-over is one clean
    strip at the right end. Exact for rectangular blanks, safe (never over-promises) for odd
    shapes. It plans sheets, stock and cost; the machine's own nesting program may still fit
    shapes closer, and importing its nest is on the roadmap. Grain direction is not kept (any
    part may turn); common-line cutting and parts inside other parts' holes are not used.
57. **Flat patterns** come from the part's DXF (lines, polylines with bulges, arcs, circles) or a
    rectangular blank size. The DXF's own unit ($INSUNITS) is used, else millimetres; the user
    can force inches or centimetres. Net area = biggest closed outline − the other closed loops;
    when the outline is loose lines the bounding box is used and the screen says so.
58. **Sheet materials** need a full sheet size and must be counted as sheets or as an area
    (sheet, m², sq ft…). Materials counted by weight or length cannot be nested yet. A full lot
    holds as many whole sheets as its quantity covers; a remnant lot is one piece whose size is
    its saved size (or read from its size text, e.g. "600 x 1200").
59. **Which jobs can be nested**: open jobs with an unfinished step on the cutting machine and a
    material line for that sheet. For the "To nest" list the machine is the job's first
    unfinished step. A job's parts already in a planned nest are not offered again; a nest may
    take only part of a job.
60. **Sheets in a nest**: remnants first (smallest first), then full sheets oldest lot first,
    then sheets still to buy. Sheets kept for another planned nest are not offered. When cut,
    a sheet comes from the planned lot if it still holds one, else from any full lot of the same
    size; missing sheets stop the cut with a message to receive them.
61. **Material per job in a nest** = each sheet's used area (sheet − off-cut kept) shared by the
    jobs on it in proportion to their parts' bounding-box area. Planning replaces the job's
    bill-of-material estimate for the nested parts with this figure (sheets still to buy count
    whole, because the off-cut only exists once cut), so the buying plan and delivery dates
    see it; cutting sets it to what was really issued; cancelling restores the estimate.
62. **Off-cuts** of 300 mm or more on both sides are kept as remnant lots of the same material,
    with the parent lot's cost, heat number, supplier and certificate, and their size.
63. **Machine time of a nest** = one setup (the longest of the jobs' cut steps) + each part's
    run time on its cut step; the setup is shared by part area. Cutting books it to each job's
    cut step at the step's rate (or the hours typed, split the same way). If operators also
    clock time on those steps, enter 0 so it is not counted twice.
64. **While a job is in a planned nest**, its sheet is not picked by hand, its cut step is not
    completed or counted on the operator screen, the job cannot be cancelled and its routing
    cannot be rebuilt. The nest does those things when it is cut (parts counted good; the step
    finishes when the job quantity is reached). Cutting needs every job released.


## DXF nesting, people and counts (2026-12-25)

65. **Quick nest** works from files only: nothing is saved on the server and stock is not touched.
    The list stays in that browser. A planned nest from jobs is still what moves stock.
66. **What is cut in a DXF**: every closed or joined outline, except layers named for bends,
    engraving, dimensions or notes, and centre or hidden lines. What was left out is named on
    screen. If the file gives no unit it is read as millimetres and the screen says so.
67. **The exported DXF** is R12, in millimetres, with the parts' true outlines on layer CUT. It has
    no lead-ins or cutting order. If a part's flat pattern changed after the nest was planned, the
    export is refused.
68. **Invitations** are links the owner sends; the app sends no e-mail. A link works once, for 7
    days. An e-mail already used in a shop cannot be invited to another one. A link stops working when the person who made it, or the
    person it is for, changes role or leaves.
69. **Owners** can only be changed by owners, and a shop always keeps one. Nobody removes themselves.
70. **Every role can see prices and costs.** Roles limit what people can change.
71. **Changing currency** changes the symbol only; amounts are not converted.
72. **Counts**: at the first counted step, good parts up to the job's quantity (scrap does not use
    it up, another piece is cut); after that, good + scrap up to the good parts of the step before.
    To make extra parts, raise the job's quantity. A wrong count, also on a finished step, is put
    right with “Correct the count” on the operator screen while the job is open; reopen a
    completed job first. The correction is kept in the job's history.
73. **A remnant put back after everything was picked** lowers what the job needs, so it is not
    bought again.
74. **Material arriving on a weekend** is used from the Monday after.
75. **Nesting samples** (`npm run db:sample-nesting -w @ironline/api -- <owner e-mail>`) only add
    records marked DEMO. They use the shop's own LASER and BRAKE work centers when it has them (a
    little extra load there) and take the next numbers for quotes, orders, jobs and lots.
76. **Automatic customer codes** skip codes someone typed by hand.

## Invoicing (2026-12-25)

77. **Invoices bill what shipped**, one order per invoice, from the order line's shipped quantity
    (there is no shipments table). Deposits and invoices before shipping are not built.
78. **Issued invoices are never changed or deleted.** Numbers are given at issue, without gaps. A
    credit note cancels the whole invoice; the user says whether its parts are invoiced again.
    Credit notes for part of an invoice are not built.
79. **One tax rate per invoice**: the customer's, else the shop's; tax is worked out on the sum of
    the printed line amounts and rounded to the cent. Two taxes at once (Canada) need one combined
    rate. What the law asks to print differs per country and goes in the small print.
80. **Who invoices:** owner, admin and accounting. Operators cannot open invoices, nor see them in
    an order's history.
81. **Payments are typed in**, never more than the balance; no money moves through the app.
82. **Dates are the server's day (UTC)**, and totals over several invoices assume one currency.
83. **Small prices**: a unit price can have 4 decimals (0.026). A price worked out from cost and
    markup keeps them only below 1.00; from 1.00 up it is rounded to the cent. Line totals are
    always rounded to the cent.
84. **Deleting a part** is only for one never used (no quote, order, job, nest, purchase, stock or
    bill of material). It goes for good, with its drawings, inspection plan and vendor prices; the
    history keeps its number. A used part can only be made inactive.
85. **A bought part on a quote** is its own material: one per piece at its unit cost, sold at its
    list price (or cost plus markup when it has none). The job then picks it from stock and the
    buying plan orders what is missing. Parts made in house are still priced from their routing.
    Quotes made before 2026-12-28 are not changed: choose the part again to fill the line.
86. **Deleting a work center** is only for one that no part, quote, job or nest uses; the message
    names the parts that use it. A used one can be made inactive instead.
87. **An operation without setup or run time** is allowed (outside work, or not timed yet), but the
    part warns about it and the operator screen says "No planned time" instead of 00:00:00.
88. **Setup before labor**: on a step with a planned setup time, labor and machine timers start only
    after someone has run the setup timer. It need not reach the planned time (a quick setup is
    fine), and one setup is enough for the whole team. Steps without setup time start directly.
89. **Unsaved work**: leaving a part, quote, order, invoice, job, report, inspection plan or the
    company settings with unsaved changes asks first (menu, search, Back, language, closing the tab).
90. **Parts cannot contain each other**, at any level.
91. **Semi-finished parts reach stock as they are counted**: a piece job of an assembly adds the good
    parts of its last step to stock at once, in one lot per job, at the estimated cost each; when the
    job finishes the lot takes the real cost (parts already used keep the estimate). Correcting the
    count takes parts back out, unless they are already used. Parts of the order's own job are not
    put into stock: they go to shipping. The assembly still waits until its piece jobs are finished.
92. **Counting by the clock** is a choice per work center, off by default. Each time the run and labor
    time (everyone's timers together) passes the planned time per part, one good part is counted. It
    never counts more than the job needs, never counts time from before it was switched on, and
    carries on from a corrected count. Setup time counts nothing. With "Finish the step", the step
    finishes once every part is counted.
93. **Parts flow from step to step**: a step can start as soon as the step before has counted one
    good part, in every job. It can never count more than it was passed, and steps still close in
    order. While an earlier step is open, run and labor timers do not stop or finish at the planned
    time, and time spent waiting for parts counts nothing by the clock. A nest is cut only once the
    steps before it are finished. Delivery promises still plan the steps one after another, so
    their dates are on the safe side.
