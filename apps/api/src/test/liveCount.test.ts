import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { laborEntries } from "../db/schema.ts";
import { autoFinish } from "../services/floor.ts";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

const S30 = 30 / 3600; // 30 seconds of work per part

/** An order for 100 boxes, each with 2 clips made in house: a piece job for 200 clips on PRESS. */
async function clips(over: { wc?: object; steps?: number; setupHours?: number } = {}) {
  const { call } = await shop(env.app);
  const press = (await call("POST", "/work-centers", { code: "PRESS", name: "Press", hourlyRate: 60, ...over.wc })).body;
  const asm = (await call("POST", "/work-centers", { code: "ASM", name: "Assembly", hourlyRate: 60 })).body;
  const step = { workCenterId: press.id, runHoursPerUnit: S30, setupHours: over.setupHours ?? 0 };
  const clip = (await call("POST", "/items", { partNumber: "CLIP", description: "Clip", routing: Array(over.steps ?? 1).fill(step) })).body;
  const box = (await call("POST", "/items", { partNumber: "BOX", description: "Box", routing: [{ workCenterId: asm.id, runHoursPerUnit: 0.1 }], bom: [{ componentItemId: clip.id, quantityPer: 2 }] })).body;
  const cust = (await call("POST", "/customers", { name: "C" })).body;
  const quote = (await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: box.id, description: "Box", quantity: 100 }] })).body;
  const order = (await call("POST", `/quotes/${quote.id}/convert`, {})).body;
  const topId = (await call("GET", `/sales-orders/${order.id}`)).body.lines[0].jobs[0].id as string;
  await call("POST", `/jobs/${topId}/status`, { status: "released" });
  const top = (await call("GET", `/jobs/${topId}`)).body;
  const pieceId = top.children[0].id as string;
  const piece = async () => (await call("GET", `/jobs/${pieceId}`)).body;
  const ops = (await piece()).operations.map((o: { id: string }) => o.id) as string[];
  const stock = async () => (await call("GET", `/inventory/items/${clip.id}`)).body;
  const good = async (i = 0) => (await piece()).operations[i].quantityGood as number;
  /** Pretend the timers on a step started this many seconds ago. */
  const ago = (op: string, secs: number) => env.db.update(laborEntries).set({ startedAt: new Date(Date.now() - secs * 1000) }).where(eq(laborEntries.jobOperationId, op));
  return { call, press, clip, top, topId, pieceId, piece, ops, stock, good, ago, tick: () => autoFinish(env.db) };
}

describe("semi-finished parts reach stock while the job runs", () => {
  it("adds counted parts to one lot, takes corrections back, and ends at the real cost", async () => {
    const t = await clips();
    const op = t.ops[0]!;
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "run" });
    await t.call("POST", `/floor/operations/${op}/count`, { quantityGood: 3 });
    await t.call("POST", `/floor/operations/${op}/count`, { quantityGood: 2 });
    let s = await t.stock();
    expect(s.onHand).toBe(5);
    expect(s.lots).toHaveLength(1);
    expect(s.ledger).toHaveLength(1);
    expect(s.lots[0].unitCost).toBe(0.5); // 30 s at 60 an hour
    expect((await t.call("GET", `/jobs/${t.topId}`)).body.children[0].quantityCompleted).toBe(5);

    await t.call("POST", `/floor/operations/${op}/correct`, { quantityGood: 4, quantityScrap: 1 });
    expect((await t.stock()).onHand).toBe(4);

    // The assembly may take finished pieces early; those can no longer be corrected away.
    await t.call("POST", `/floor/materials/${t.top.materials[0].id}/pick`, { quantity: 3 });
    const refused = await t.call("POST", `/floor/operations/${op}/correct`, { quantityGood: 2 });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe("3 of these parts are already used from stock, so the count cannot go below that");
    expect(await t.good()).toBe(4);

    await t.ago(op, 7200); // two hours at 60 = 120 for 200 parts
    expect((await t.call("POST", `/floor/operations/${op}/complete`, { quantityGood: 196 })).body.jobComplete).toBe(true);
    s = await t.stock();
    expect(s.onHand).toBe(197);
    expect(s.lots).toHaveLength(1);
    expect(s.lots[0].unitCost).toBeCloseTo(0.6, 3);

    // Reopened and finished again: nothing twice.
    await t.call("POST", `/jobs/${t.pieceId}/status`, { status: "in_progress" });
    await t.call("POST", `/jobs/${t.pieceId}/status`, { status: "complete" });
    expect((await t.stock()).onHand).toBe(197);
  });

  it("only the last step makes finished parts, and the order's own job stays out of stock", async () => {
    const t = await clips({ steps: 2 });
    await t.call("POST", `/floor/operations/${t.ops[0]}/count`, { quantityGood: 10 });
    expect((await t.stock()).onHand).toBe(0);
    await t.call("POST", `/floor/operations/${t.ops[0]}/complete`, { quantityGood: 190 });
    expect((await t.stock()).onHand).toBe(0);
    await t.call("POST", `/floor/operations/${t.ops[1]}/count`, { quantityGood: 7 });
    expect((await t.stock()).onHand).toBe(7);
    await t.call("POST", `/floor/operations/${t.ops[1]}/complete`, { quantityGood: 193 });
    const m = t.top.materials[0];
    await t.call("POST", `/floor/materials/${m.id}/pick`, { quantity: 200 });
    await t.call("POST", `/floor/operations/${t.top.operations[0].id}/count`, { quantityGood: 6 });
    const top = (await t.call("GET", `/jobs/${t.topId}`)).body;
    expect(top.quantityCompleted).toBe(6);
    expect((await t.call("GET", `/inventory/items/${top.itemId ?? top.part.id}`)).body.onHand).toBe(0);
  });
});

describe("counting by the clock", () => {
  it("adds one part to stock every 30 s, once, however often it is checked", async () => {
    const t = await clips({ wc: { countByClock: true } });
    const op = t.ops[0]!;
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "labor" });
    await t.ago(op, 29);
    await t.tick();
    expect((await t.stock()).onHand).toBe(0);
    await t.ago(op, 95);
    await Promise.all([t.tick(), t.tick(), t.tick(), t.call("GET", `/floor/operations/${op}`)]);
    expect(await t.good()).toBe(3);
    expect((await t.stock()).onHand).toBe(3);

    // A corrected count does not jump back; the clock carries on from it.
    await t.call("POST", `/floor/operations/${op}/correct`, { quantityGood: 2 });
    await t.tick();
    expect(await t.good()).toBe(2);
    await t.ago(op, 125);
    await t.tick();
    expect(await t.good()).toBe(3);

    // A part counted by hand is not counted again by the clock.
    await t.call("POST", `/floor/operations/${op}/count`, { quantityGood: 1 });
    await t.ago(op, 155);
    await t.tick();
    expect(await t.good()).toBe(4);

    // Pause and start again: nothing is added for the pause.
    await t.call("POST", `/floor/operations/${op}/stop`, {});
    await t.tick();
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "run" });
    await t.tick();
    expect(await t.good()).toBe(4);
  });

  it("stops at the job's quantity, and closing with an old screen adds nothing twice", async () => {
    const t = await clips({ wc: { countByClock: true } });
    const op = t.ops[0]!;
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "run" });
    await t.ago(op, 199 * 30 + 5);
    await t.tick();
    expect(await t.good()).toBe(199);
    // The screen showed 195 and the operator adds the last 5.
    const done = await t.call("POST", `/floor/operations/${op}/complete`, { quantityGood: 5, seen: 195 });
    expect(done.status).toBe(200);
    expect(await t.good()).toBe(200);
    expect((await t.stock()).onHand).toBe(200);

    const u = await clips({ wc: { countByClock: true } });
    await u.call("POST", `/floor/operations/${u.ops[0]}/start`, { kind: "run" });
    await u.ago(u.ops[0]!, 100_000);
    await u.tick();
    expect(await u.good()).toBe(200);
  });

  it("finishes the step when every part is counted, scrap made again", async () => {
    const t = await clips({ wc: { countByClock: true, atPlannedTime: "complete" } });
    const op = t.ops[0]!;
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "run" });
    await t.call("POST", `/floor/operations/${op}/count`, { quantityScrap: 2 });
    await t.ago(op, 200 * 30 + 1);
    await t.tick();
    expect(await t.good()).toBe(198);
    expect((await t.piece()).status).toBe("in_progress");
    await t.ago(op, 202 * 30 + 1);
    await t.tick();
    const done = await t.piece();
    expect(done.status).toBe("complete");
    expect(done.operations[0].quantityGood).toBe(200);
    expect((await t.stock()).onHand).toBe(200);
  });

  it("is off unless chosen, ignores setup, and never counts time from before it was switched on", async () => {
    const t = await clips();
    const op = t.ops[0]!;
    await t.call("POST", `/floor/operations/${op}/start`, { kind: "run" });
    await t.ago(op, 600);
    await t.tick();
    expect(await t.good()).toBe(0);
    expect((await t.call("PATCH", `/work-centers/${t.press.id}`, { countByClock: true })).body.countByClock).toBe(true);
    await t.tick();
    expect(await t.good()).toBe(0);
    await t.ago(op, 635);
    await t.tick();
    expect(await t.good()).toBe(1);

    const u = await clips({ wc: { countByClock: true }, setupHours: 0.5 });
    await u.call("POST", `/floor/operations/${u.ops[0]}/start`, { kind: "setup" });
    await u.ago(u.ops[0]!, 600);
    await u.tick();
    expect(await u.good()).toBe(0);
  });
});
