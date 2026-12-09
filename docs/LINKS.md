# How the sections are linked

Ironline is one system, not a set of separate screens. Each section takes its data from the
one before it and checks the others before it lets anything happen. This page lists every
link: what passes along it, and the rule that guards it. Technical design: `ARCHITECTURE.md`.
Why each rule is set the way it is: `ASSUMPTIONS.md` (numbers in brackets).

## The flow

```mermaid
flowchart LR
  CRM[Customers] --> Q[Quote]
  ITEMS[Parts: routing + bill of materials] --> Q
  Q -- "delivery date: material + work center queues" --> PROMISE{{Delivery promise}}
  INV[Inventory: stock, reserved] --> PROMISE
  PO[Purchase orders: due dates] --> PROMISE
  VEND[Vendors: lead times] --> PROMISE
  WC[Work centers: hours/day, queue] --> PROMISE
  Q -- "won" --> SO[Sales order]
  SO --> JOB[Job]
  JOB -- "pieces made in house" --> PIECE[Piece jobs]
  JOB -- "material it still needs" --> PLAN[Buying plan]
  PLAN --> PO
  PO -- "received on/after due date" --> INV
  JOB -- "released" --> FLOOR[Shop floor]
  INV -- "pick: free stock only" --> FLOOR
  FLOOR -- "good parts, scrap, hours" --> JOB
  FLOOR --> QA[Quality: inspections]
  JOB -- "complete: every step done" --> SO
  SO -- "ship: made − shipped" --> SHIP[Shipping]
```

The same thing in words, in the order a part travels:

1. **Quote** is priced from the part's routing (steps on work centers) and bill of materials.
2. **Delivery promise** on the quote: what the job would need, free stock after open jobs,
   open purchase orders, vendor lead times, and each work center's queue → earliest ship
   date. [53]
3. **Won** → sales order. Each line gets the calculated date (or the quoted one, or a date
   chosen by hand, recorded in the log). [53]
4. **Job** per order line, with its steps and materials; pieces made in house get their own
   jobs, which must finish before the assembly step can start.
5. **Buying plan** reads what open jobs still need, minus stock and open purchase orders,
   and proposes what to buy from which vendor.
6. **Purchase order** → **receipt** into stock as lots. Not before the due date without an
   early-arrival note. [52]
7. **Release** the job: it now holds the stock it still needs, in release order. [51]
8. **Shop floor**: pick material (only free stock), run each step, log good parts, scrap and
   hours. Scrap shows as missing parts on the order, with a button to make them. [50, 51]
9. **Complete** the job: only when every step is done; the good parts of the last step are
   what was made. [50]
10. **Ship**: only parts made and not yet shipped. The order is "ready to ship" only when
    nothing is missing. [50]

## Every link and its guard

| From → to | What passes | Rule (where it is enforced) |
|---|---|---|
| Parts → Quote | routing, bill of materials, prices | Copied when the part is chosen; the quote keeps its own copy (`quotes.ts`) |
| Quote → Delivery promise | steps, materials, quantities | Same content the job would get (`promise.ts`, `@ironline/shared` promise.ts) |
| Inventory → Delivery promise | on hand − what open jobs still need | New orders come after every open job [53] |
| Purchase orders → Delivery promise | open lines with due dates | Earliest first; what is still short is bought after the vendor lead time; drafts, undated and late orders are flagged [53] |
| Vendors → Delivery promise | main vendor lead time, minimum order | No vendor → shown as "not checked", never guessed [53] |
| Work centers → Delivery promise | hours a day, hours already queued | Steps queue Monday–Friday; outside work not capacity-planned [53] |
| Quote → Sales order | lines, prices, due dates | Only a draft or sent quote; the calculation is kept in the order log (`convertQuote`) |
| Sales order → Job | line, quantity, due date | One job per line; a new one only for missing parts (`createJobFromOrderLine`) [51]; none for a cancelled, shipped or closed order [54] |
| Job → Piece jobs | made-in-house components | Assembly step waits until its piece jobs are finished (`subjobs.ts`) |
| Job → Buying plan | material still to pick | Planned, released and in-progress jobs count (`purchasing.ts` plan) |
| Buying plan → Purchase order | item, quantity, vendor, due = today + lead time | Vendor minimum applied |
| Purchase order → Inventory | lots with cost, heat number, supplier | Only sent orders; never more than ordered; early only with a note [52]; the rest can be closed short [55] |
| Inventory → Shop floor (pick) | lots, first in first out | Job must be released; only free stock, earlier-released jobs first [51] |
| Shop floor → Job | good parts, scrap, hours, cost | A step can't start before its pieces exist or its material is picked. Known gap: the server still lets a step be completed out of order, and counts are not capped (roadmap) |
| Shop floor → Quality | inspection results per piece | Characteristics from the part; results kept per job |
| Job → Sales order | parts made | Job complete only when all steps are done [50]; order ready only when nothing is missing |
| Sales order → Shipping | parts made − shipped | Never more than made [50] |

## Still to link

Gaps found while mapping the links, ranked, with the rule we propose, are kept in
`ROADMAP.md` under "Links still to build".
