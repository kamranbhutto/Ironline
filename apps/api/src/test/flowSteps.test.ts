import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { laborEntries } from "../db/schema.ts";
import { autoFinish } from "../services/floor.ts";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

/** A job for 10 headrests sewn in three steps at different benches, 60 s per part each. */
async function sewing(wc: object = {}, secs = [60, 60, 60]) {
  const { call } = await shop(env.app);
  const routing = [];
  for (const [i, s] of secs.entries()) routing.push({ workCenterId: (await call("POST", "/work-centers", { code: `SEW-${i}`, name: "Sewing", hourlyRate: 60, ...wc })).body.id, runHoursPerUnit: s / 3600 });
  const part = (await call("POST", "/items", { partNumber: "HR-001", description: "Headrest", routing })).body;
  const cust = (await call("POST", "/customers", { name: "C" })).body;
  const quote = (await call("POST", "/quotes", { customerId: cust.id, lines: [{ itemId: part.id, description: "Headrest", quantity: 10 }] })).body;
  const order = (await call("POST", `/quotes/${quote.id}/convert`, {})).body;
  const jobId = (await call("GET", `/sales-orders/${order.id}`)).body.lines[0].jobs[0].id as string;
  await call("POST", `/jobs/${jobId}/status`, { status: "released" });
  const job = async () => (await call("GET", `/jobs/${jobId}`)).body;
  const ops = (await job()).operations.map((o: { id: string }) => o.id) as string[];
  const op = (i: number, what: string, body: object = {}) => call("POST", `/floor/operations/${ops[i]}/${what}`, body);
  const states = async () => (await job()).operations.map((o: { status: string }) => o.status);
  const good = async () => (await job()).operations.map((o: { quantityGood: number }) => o.quantityGood);
  const ago = (i: number, s: number) => env.db.update(laborEntries).set({ startedAt: new Date(Date.now() - s * 1000) }).where(and(eq(laborEntries.jobOperationId, ops[i]!), isNull(laborEntries.endedAt)));
  return { call, jobId, job, ops, op, states, good, ago, routing, tick: () => autoFinish(env.db) };
}

describe("parts flow from step to step", () => {
  it("opens the next step after the first good part and never lets it pass the step before", async () => {
    const t = await sewing();
    expect(await t.states()).toEqual(["ready", "pending", "pending"]);
    expect((await t.op(1, "start", { kind: "labor" })).status).toBe(409);
    await t.op(0, "start", { kind: "labor" });
    await t.op(0, "count", { quantityScrap: 1 });
    expect(await t.states()).toEqual(["running", "pending", "pending"]); // scrap is not passed on
    await t.op(0, "count", { quantityGood: 1 });
    expect(await t.states()).toEqual(["running", "ready", "pending"]);

    expect((await t.op(1, "start", { kind: "labor" })).status).toBe(200);
    expect((await t.op(1, "count", { quantityGood: 2 })).status).toBe(409);
    // A step still open with nothing counted passes nothing on, not the parts of the step before it.
    expect((await t.op(2, "count", { quantityGood: 1 })).body.error.message).toBe("No parts are waiting here: count them at the step before first");
    expect((await t.op(1, "count", { quantityGood: 1 })).status).toBe(200);
    expect(await t.states()).toEqual(["running", "running", "ready"]);
    const queue = (await t.call("GET", `/floor/work-centers/${t.routing[2]!.workCenterId}/queue`)).body;
    expect(queue[0].partsHere).toBe(1);
    await t.op(2, "count", { quantityGood: 1 });
    expect((await t.job()).quantityCompleted).toBe(1);
    expect((await t.op(0, "correct", { quantityGood: 0 })).status).toBe(409);
  });

  it("closes steps in order, and closing one does not open the step after next", async () => {
    const t = await sewing();
    await t.op(0, "count", { quantityGood: 4 });
    await t.op(1, "start", { kind: "labor" });
    const early = await t.op(1, "complete", { quantityGood: 4 });
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain("Step 10 is still making parts");
    expect((await t.op(0, "complete", { quantityGood: 6 })).body.nextOperationId).toBe(t.ops[1]);
    expect(await t.states()).toEqual(["done", "running", "pending"]);
    await t.op(1, "complete", { quantityGood: 10 });
    expect((await t.op(2, "complete", { quantityGood: 10 })).body.jobComplete).toBe(true);
    expect((await t.job()).quantityCompleted).toBe(10);
  });

  it("waits again when the only count was a mistake, and survives un-releasing the job", async () => {
    const t = await sewing();
    await t.op(0, "count", { quantityGood: 1 });
    await t.op(0, "correct", { quantityGood: 0 });
    expect(await t.states()).toEqual(["ready", "pending", "pending"]);
    await t.op(0, "count", { quantityGood: 1 });
    await t.call("POST", `/jobs/${t.jobId}/status`, { status: "planned" });
    expect(await t.states()).toEqual(["pending", "pending", "pending"]);
    await t.call("POST", `/jobs/${t.jobId}/status`, { status: "released" });
    expect(await t.states()).toEqual(["ready", "ready", "pending"]);
  });

  it("by the clock: a faster step waits for parts, makes up no waiting time, and finishes last", async () => {
    const t = await sewing({ countByClock: true, atPlannedTime: "complete" }, [60, 30]);
    await t.op(0, "start", { kind: "labor" });
    await t.ago(0, 185);
    await t.tick();
    expect(await t.good()).toEqual([3, 0]);
    await t.op(1, "start", { kind: "labor" });
    await t.ago(1, 155); // time for 5, but only 3 are here
    await t.tick();
    expect(await t.good()).toEqual([3, 3]);
    expect(await t.states()).toEqual(["running", "running"]); // caught up, not finished
    await t.ago(0, 245);
    await t.tick();
    expect(await t.good()).toEqual([4, 3]); // the fourth part has only just arrived
    await t.ago(1, 185);
    await t.tick();
    expect(await t.good()).toEqual([4, 4]);

    await t.ago(0, 605); // step 10 makes its last part and closes
    await t.tick();
    expect(await t.states()).toEqual(["done", "running"]);
    await t.ago(1, 185 + 6 * 30);
    await t.tick();
    expect(await t.good()).toEqual([10, 10]);
    expect((await t.job()).status).toBe("complete");
  });

  it("without the clock: a step at its planned time goes on while the step before is open", async () => {
    const t = await sewing({ atPlannedTime: "complete" }, [60, 60]);
    await t.op(0, "count", { quantityGood: 2 });
    await t.op(0, "start", { kind: "labor" });
    await t.op(1, "start", { kind: "labor" });
    await t.ago(1, 900);
    await t.tick();
    expect(await t.states()).toEqual(["running", "running"]);
    expect(await t.good()).toEqual([2, 0]);
    await t.op(0, "complete", { quantityGood: 8 });
    await t.tick();
    const done = await t.job();
    expect(done.status).toBe("complete");
    expect(done.quantityCompleted).toBe(10);
    expect(done.operations[1].actualHours).toBeCloseTo(0.25, 2); // all 15 minutes, not cut at the planned 10
  });
});
