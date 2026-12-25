import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COOKIE } from "../app.ts";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

/** Call the API as whoever holds this session cookie. */
const as = (cookie?: string) => async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const r = await env.app.inject({ method, url: `/api/v1${url}`, payload: payload as object, cookies: cookie ? { [COOKIE]: cookie } : {} });
  return { status: r.statusCode, body: r.body ? r.json() : null, cookie: r.cookies.find((c) => c.name === COOKIE)?.value };
};
const nobody = as();
let n = 0;
async function join(owner: Awaited<ReturnType<typeof shop>>, role: string) {
  const email = `p${++n}-${Date.now()}@example.test`;
  const inv = await owner.call("POST", "/team/invites", { name: `Person ${n}`, email, role });
  expect(inv.status).toBe(201);
  const joined = await nobody("POST", "/auth/join", { token: inv.body.token, password: "a long enough password" });
  expect(joined.status).toBe(200);
  return { email, token: inv.body.token as string, call: as(joined.cookie), id: joined.body.user.id as string, me: joined.body };
}

describe("people in a shop", () => {
  it("joins by link once, with the role given and only that shop's data", async () => {
    const a = await shop(env.app, "Shop A");
    await a.call("POST", "/customers", { name: "A's customer" });
    const op = await join(a, "operator");
    expect(op.me).toMatchObject({ role: "operator", org: { name: "Shop A" } });
    expect((await op.call("GET", "/customers")).body).toHaveLength(1);
    expect((await op.call("POST", "/customers", { name: "x" })).status).toBe(403);
    // The link is dead, before and after a password is offered.
    expect((await nobody("POST", "/auth/link", { token: op.token })).status).toBe(410);
    expect((await nobody("POST", "/auth/join", { token: op.token, password: "another long password" })).status).toBe(410);
    // They can log in themselves; the owner's list shows them, and never a token.
    expect((await nobody("POST", "/auth/login", { email: op.email, password: "a long enough password" })).status).toBe(200);
    const list = await a.call("GET", "/team");
    expect(list.body.members.map((m: { role: string }) => m.role)).toEqual(["owner", "operator"]);
    expect(JSON.stringify(list.body)).not.toMatch(/token/i);
    // Only owners and admins manage people.
    for (const [m, u, b] of [["GET", "/team"], ["POST", "/team/invites", { name: "x", email: "x@example.test", role: "viewer" }], ["PUT", "/org", { name: "Hacked", currency: "EUR" }], ["POST", `/team/${a.me.user.id}/reset-link`], ["PATCH", `/team/${op.id}`, { role: "owner" }]] as const)
      expect((await op.call(m, u, b)).status).toBe(403);
  });

  it("keeps owners safe from admins, and a shop from losing its last owner", async () => {
    const a = await shop(env.app, "Shop O");
    const admin = await join(a, "admin");
    const owner = a.me.user.id;
    expect((await admin.call("POST", `/team/${owner}/reset-link`)).status).toBe(403);
    expect((await admin.call("PATCH", `/team/${owner}`, { role: "viewer" })).status).toBe(403);
    expect((await admin.call("DELETE", `/team/${owner}`)).status).toBe(403);
    expect((await admin.call("PATCH", `/team/${admin.id}`, { role: "owner" })).status).toBe(403);
    expect((await admin.call("POST", "/team/invites", { name: "x", email: "boss@example.test", role: "owner" })).status).toBe(403);
    expect((await a.call("PATCH", `/team/${owner}`, { role: "admin" })).status).toBe(409);
    expect((await a.call("DELETE", `/team/${owner}`)).status).toBe(400);
  });

  it("cannot reach people or accounts of another shop", async () => {
    const a = await shop(env.app, "Shop X"), b = await shop(env.app, "Shop Y");
    expect((await a.call("POST", `/team/${b.me.user.id}/reset-link`)).status).toBe(404);
    expect((await a.call("DELETE", `/team/${b.me.user.id}`)).status).toBe(404);
    expect((await a.call("POST", "/team/invites", { name: "x", email: b.me.user.email, role: "viewer" })).status).toBe(409);
    const inv = await a.call("POST", "/team/invites", { name: "x", email: "pending@example.test", role: "viewer" });
    expect((await b.call("DELETE", `/team/invites/${inv.body.id}`)).status).toBe(404);
    // Signing up with the invited e-mail first: the link cannot take that account over.
    await nobody("POST", "/auth/signup", { orgName: "Own shop", name: "P", email: "pending@example.test", password: "their own password" });
    expect((await nobody("POST", "/auth/join", { token: inv.body.token, password: "attacker password" })).status).toBe(409);
    expect((await nobody("POST", "/auth/login", { email: "pending@example.test", password: "their own password" })).status).toBe(200);
  });

  it("resets a forgotten password, changes your own, and removal logs out at once", async () => {
    const a = await shop(env.app, "Shop R");
    const p = await join(a, "planner");
    const link = await a.call("POST", `/team/${p.id}/reset-link`);
    expect((await nobody("POST", "/auth/link", { token: link.body.token })).body).toMatchObject({ kind: "reset", email: p.email, orgName: "Shop R" });
    const back = await nobody("POST", "/auth/join", { token: link.body.token, password: "brand new password" });
    expect(back.status).toBe(200);
    expect((await p.call("GET", "/auth/me")).status).toBe(401); // old session ended
    expect((await nobody("POST", "/auth/login", { email: p.email, password: "a long enough password" })).status).toBe(401);
    const me = as(back.cookie);
    expect((await me("POST", "/auth/password", { current: "wrong", next: "yet another password" })).status).toBe(400);
    expect((await me("POST", "/auth/password", { current: "brand new password", next: "yet another password" })).status).toBe(200);
    expect((await me("GET", "/auth/me")).status).toBe(200);
    expect((await a.call("DELETE", `/team/${p.id}`)).status).toBe(204);
    expect((await me("GET", "/auth/me")).status).toBe(401);
    // An account in no shop: a clean refusal, not a crash.
    expect((await nobody("POST", "/auth/login", { email: p.email, password: "yet another password" })).status).toBe(403);
    // Another shop's link cannot set a new password on it; its own password works.
    const b = await shop(env.app, "Shop S");
    const other = await b.call("POST", "/team/invites", { name: "Renamed", email: p.email, role: "viewer" });
    expect((await nobody("POST", "/auth/join", { token: other.body.token, password: "stolen password 1" })).status).toBe(400);
    // Joined there with their own password, then removed: the first shop is no longer their last one.
    const moved = await nobody("POST", "/auth/join", { token: other.body.token, password: "yet another password" });
    expect(moved.status).toBe(200);
    expect((await b.call("DELETE", `/team/${p.id}`)).status).toBe(204);
    const stale = await a.call("POST", "/team/invites", { name: "P", email: p.email, role: "viewer" });
    expect((await nobody("POST", "/auth/join", { token: stale.body.token, password: "stolen password 2" })).status).toBe(400);
    // Their last shop can invite them again with a new password.
    const again = await b.call("POST", "/team/invites", { name: "P again", email: p.email, role: "viewer" });
    expect((await nobody("POST", "/auth/join", { token: again.body.token, password: "welcome back pass" })).body.role).toBe("viewer");
  });

  it("links stop working when their maker or their person changes role", async () => {
    const a = await shop(env.app, "Shop L");
    const admin = await join(a, "admin"), p = await join(a, "planner");
    const inv = await admin.call("POST", "/team/invites", { name: "x", email: `late-${Date.now()}@example.test`, role: "admin" });
    const reset = await admin.call("POST", `/team/${p.id}/reset-link`);
    // A new role counts at once in an open session, and kills reset links made for the old one.
    await a.call("PATCH", `/team/${p.id}`, { role: "owner" });
    expect((await p.call("GET", "/auth/me")).body.role).toBe("owner");
    expect((await nobody("POST", "/auth/join", { token: reset.body.token, password: "taking the owner" })).status).toBe(410);
    await a.call("DELETE", `/team/${admin.id}`);
    expect((await nobody("POST", "/auth/join", { token: inv.body.token, password: "back by the window" })).status).toBe(410);
    // Changing your own password ends a reset link still lying around.
    const r2 = await a.call("POST", `/team/${p.id}/reset-link`);
    expect((await p.call("POST", "/auth/password", { current: "a long enough password", next: "my own new password" })).status).toBe(200);
    expect((await nobody("POST", "/auth/link", { token: r2.body.token })).status).toBe(410);
  });

  it("saves the shop's currency and details", async () => {
    const a = await shop(env.app, "Atelier");
    const r = await a.call("PUT", "/org", { name: "Atelier Martin", currency: "EUR", address: "1 rue X\n69000 Lyon", taxId: "FR123", phone: "", email: "" });
    expect(r.body.org).toMatchObject({ name: "Atelier Martin", currency: "EUR", taxId: "FR123" });
    expect((await a.call("PUT", "/org", { name: "x y", currency: "ZZZ" })).status).toBe(400);
  });
});

describe("shop floor counts", () => {
  it("steps finish in order, counts stay within what came in, and a remnant is not bought again", async () => {
    const owner = await shop(env.app, "Counts"), { call } = owner;
    const second = await join(owner, "operator");
    const wc = (await call("POST", "/work-centers", { code: "SAW", name: "Saw", hourlyRate: 60 })).body;
    const bar = (await call("POST", "/items", { partNumber: "BAR", description: "bar", type: "material", uom: "m", unitCost: 5 })).body;
    const part = (await call("POST", "/items", { partNumber: "P", description: "p", routing: [{ workCenterId: wc.id, runHoursPerUnit: 0.1 }, { workCenterId: wc.id, runHoursPerUnit: 0.1 }], bom: [{ componentItemId: bar.id, quantityPer: 1 }] })).body;
    await call("POST", "/inventory/receive", { itemId: bar.id, quantity: 50, unitCost: 5 });
    const c = (await call("POST", "/customers", { name: "C" })).body;
    const q = (await call("POST", "/quotes", { customerId: c.id, lines: [{ itemId: part.id, description: "p", quantity: 10 }] })).body;
    const so = (await call("GET", `/sales-orders/${(await call("POST", `/quotes/${q.id}/convert`, {})).body.id}`)).body;
    const id = so.lines[0].jobs[0].id;
    await call("POST", `/jobs/${id}/status`, { status: "released" });
    const job = (await call("GET", `/jobs/${id}`)).body;
    const [one, two] = job.operations;
    await call("POST", `/floor/materials/${job.materials[0].id}/pick`, { quantity: 10 });
    await call("POST", `/floor/materials/${job.materials[0].id}/remnant`, { quantity: 2, dimensions: "2 m" });
    expect((await call("GET", `/jobs/${id}`)).body.materials[0]).toMatchObject({ quantityIssued: 8, quantityRequired: 8 });

    expect((await call("POST", `/floor/operations/${two.id}/complete`, { quantityGood: 10, quantityScrap: 0 })).body.error.message).toContain("not ready yet");
    expect((await call("POST", `/floor/operations/${one.id}/count`, { quantityGood: 11, quantityScrap: 0 })).body.error.message).toContain("Only 10 parts");
    expect((await call("POST", `/floor/operations/${one.id}/count`, { quantityGood: 4, quantityScrap: 1 })).status).toBe(200);
    expect((await call("POST", `/floor/operations/${one.id}/complete`, { quantityGood: 7, quantityScrap: 0 })).status).toBe(409); // 4 + 7 is more than 10
    expect((await call("POST", `/floor/operations/${one.id}/complete`, { quantityGood: 5, quantityScrap: 0 })).status).toBe(200);
    expect((await call("POST", `/floor/operations/${two.id}/complete`, { quantityGood: 10, quantityScrap: 0 })).body.error.message).toContain("Only 9 good parts");
    // A wrong count can be put right, within what the job and the next step allow.
    const correct = (op: string, quantityGood: number) => call("POST", `/floor/operations/${op}/correct`, { quantityGood, quantityScrap: 1 });
    expect((await correct(one.id, 11)).status).toBe(409);
    expect((await correct(one.id, 5)).status).toBe(200);
    await call("POST", `/floor/operations/${two.id}/count`, { quantityGood: 4 });
    expect((await correct(one.id, 3)).body.error.message).toContain("already counted 4");
    expect((await correct(one.id, 9)).status).toBe(200);
    // Two people clocked on the step: closing it adds the parts once.
    for (const who of [call, second.call]) expect((await who("POST", `/floor/operations/${two.id}/start`, { kind: "run" })).status).toBe(200);
    expect((await call("POST", `/floor/operations/${two.id}/complete`, { quantityGood: 5, quantityScrap: 0 })).status).toBe(200);
    expect((await call("GET", `/jobs/${id}`)).body).toMatchObject({ status: "complete", quantityCompleted: 9 });
  });
});
