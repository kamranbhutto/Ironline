/**
 * The people in a shop: invite links, roles, password resets, and the shop's own details.
 *
 * There is no e-mail sending yet, so an owner or admin makes a link and passes it on. A link works
 * once and for 7 days; only its hash is stored. The link carries the person's chance to set their
 * own password, so nobody else ever knows it.
 *
 * Limits that keep one shop out of another's accounts: an e-mail that already belongs to a shop
 * cannot be invited, and a password can only be reset for someone who is in this shop alone.
 */
import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { and, asc, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { ROLES, type Role } from "@ironline/shared";
import type { Db, Tx } from "../db/client.ts";
import { events, invites, memberships, organizations, sessions, users } from "../db/schema.ts";
import { ADMINS, badRequest, conflict, HttpError, notFound, requireRole, type Ctx } from "../ctx.ts";
import { createSession } from "./auth.ts";
import { logEvent } from "./common.ts";

const LINK_DAYS = 7;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const password = z.string().min(10).max(200);

export const inviteSchema = z.object({ name: z.string().trim().min(1).max(120), email: z.email().trim().toLowerCase(), role: z.enum(ROLES) });
export const roleSchema = z.object({ role: z.enum(ROLES) });
export const tokenSchema = z.object({ token: z.string().min(20).max(200) });
export const joinSchema = tokenSchema.extend({ password });
export const passwordSchema = z.object({ current: z.string().min(1).max(200), next: password });
export const orgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  currency: z.enum(["USD", "EUR", "GBP", "CAD", "CHF", "AUD", "MAD", "TND", "DZD", "XOF", "AED", "SAR", "PKR", "INR", "PLN", "SEK", "NOK", "DKK", "MXN", "BRL"]),
  address: z.string().trim().max(500).default(""),
  phone: z.string().trim().max(50).default(""),
  email: z.email().or(z.literal("")).default(""),
  taxId: z.string().trim().max(100).default(""),
  /** Usual tax on invoices, in percent; bank details and small print for the foot of the invoice. */
  taxRate: z.number().min(0).max(100).default(0),
  paymentInfo: z.string().trim().max(1000).default(""),
  invoiceFooter: z.string().trim().max(1000).default(""),
});

export async function team(db: Db, ctx: Ctx) {
  requireRole(ctx, ADMINS);
  const members = await db
    .select({ userId: users.id, name: users.name, email: users.email, role: memberships.role, since: memberships.createdAt, lastLogin: sql<string | null>`(select max(s.created_at) from sessions s where s.user_id = ${users.id} and s.org_id = ${ctx.orgId})` })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, ctx.orgId))
    .orderBy(asc(memberships.createdAt));
  const pending = await db
    .select({ id: invites.id, name: invites.name, email: invites.email, role: invites.role, expiresAt: invites.expiresAt })
    .from(invites)
    .where(and(eq(invites.orgId, ctx.orgId), eq(invites.kind, "invite"), isNull(invites.usedAt), gt(invites.expiresAt, new Date())))
    .orderBy(asc(invites.createdAt));
  return { members, pending };
}

const newLink = () => {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: sha256(token), expiresAt: new Date(Date.now() + LINK_DAYS * 86_400_000) };
};

/** Only an owner may make, change or remove an owner. */
function ownersOnly(ctx: Ctx, ...roles: string[]) {
  if (roles.includes("owner") && ctx.role !== "owner") throw new HttpError(403, "forbidden", "Only an owner can do this for an owner");
}

export async function invite(db: Db, ctx: Ctx, input: z.infer<typeof inviteSchema>) {
  requireRole(ctx, ADMINS);
  ownersOnly(ctx, input.role);
  return db.transaction(async (tx) => {
    const [taken] = await tx.select({ id: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(eq(users.email, input.email));
    if (taken) throw conflict("This e-mail already has an Ironline account");
    // A new link replaces the one sent before.
    await tx.delete(invites).where(and(eq(invites.orgId, ctx.orgId), eq(invites.email, input.email), isNull(invites.usedAt)));
    const link = newLink();
    const [row] = await tx.insert(invites).values({ orgId: ctx.orgId, kind: "invite", email: input.email, name: input.name, role: input.role, tokenHash: link.tokenHash, expiresAt: link.expiresAt, createdBy: ctx.userId }).returning({ id: invites.id });
    await logEvent(tx, ctx, "organization", ctx.orgId, "member_invited", { email: input.email, role: input.role });
    return { id: row!.id, token: link.token, expiresAt: link.expiresAt };
  });
}

export async function cancelInvite(db: Db, ctx: Ctx, id: string) {
  requireRole(ctx, ADMINS);
  const [row] = await db.delete(invites).where(and(eq(invites.orgId, ctx.orgId), eq(invites.id, id), isNull(invites.usedAt))).returning({ id: invites.id });
  if (!row) throw notFound("Invitation");
}

/** Links made for or by someone stop working when their place in the shop changes. */
const dropLinks = (tx: Tx, orgId: string, userId: string) =>
  tx.delete(invites).where(and(eq(invites.orgId, orgId), or(eq(invites.userId, userId), eq(invites.createdBy, userId)), isNull(invites.usedAt)));

async function member(tx: Tx, ctx: Ctx, userId: string) {
  // All of the shop's members are locked, so two owners cannot remove each other at once.
  const all = await tx.select().from(memberships).where(eq(memberships.orgId, ctx.orgId)).for("update");
  const m = all.find((x) => x.userId === userId);
  if (!m) throw notFound("Person");
  return { m, owners: all.filter((x) => x.role === "owner").length };
}

/** A link for someone who forgot their password. */
export async function resetLink(db: Db, ctx: Ctx, userId: string) {
  requireRole(ctx, ADMINS);
  return db.transaction(async (tx) => {
    const { m } = await member(tx, ctx, userId);
    ownersOnly(ctx, m.role);
    const [other] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), ne(memberships.orgId, ctx.orgId)));
    if (other) throw conflict("This person also works in another shop, so their password cannot be reset from here");
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    await tx.delete(invites).where(and(eq(invites.userId, userId), isNull(invites.usedAt)));
    const link = newLink();
    await tx.insert(invites).values({ orgId: ctx.orgId, kind: "reset", email: u!.email, name: u!.name, role: m.role, userId, tokenHash: link.tokenHash, expiresAt: link.expiresAt, createdBy: ctx.userId });
    await logEvent(tx, ctx, "organization", ctx.orgId, "password_link", { email: u!.email });
    return { token: link.token, expiresAt: link.expiresAt };
  });
}

export async function setRole(db: Db, ctx: Ctx, userId: string, role: Role) {
  requireRole(ctx, ADMINS);
  await db.transaction(async (tx) => {
    const { m, owners } = await member(tx, ctx, userId);
    ownersOnly(ctx, m.role, role);
    if (m.role === "owner" && role !== "owner" && owners < 2) throw conflict("A shop needs at least one owner. Make someone else an owner first.");
    await tx.update(memberships).set({ role }).where(eq(memberships.id, m.id));
    await dropLinks(tx, ctx.orgId, userId);
    await logEvent(tx, ctx, "organization", ctx.orgId, "member_role", { userId, from: m.role, to: role });
  });
}

/** Take someone out of the shop. Their past work keeps their name; they are logged out at once. */
export async function removeMember(db: Db, ctx: Ctx, userId: string) {
  requireRole(ctx, ADMINS);
  if (userId === ctx.userId) throw badRequest("You cannot remove yourself");
  await db.transaction(async (tx) => {
    const { m } = await member(tx, ctx, userId);
    ownersOnly(ctx, m.role);
    await tx.delete(memberships).where(eq(memberships.id, m.id));
    await tx.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.orgId, ctx.orgId)));
    await dropLinks(tx, ctx.orgId, userId);
    await logEvent(tx, ctx, "organization", ctx.orgId, "member_removed", { userId });
  });
}

const DEAD_LINK = () => new HttpError(410, "link_dead", "This link has expired or was already used. Ask for a new one.");

/** Who a link is for, shown before the password is set. */
export async function openLink(db: Db, token: string) {
  const [row] = await db
    .select({ kind: invites.kind, email: invites.email, name: invites.name, orgName: organizations.name })
    .from(invites)
    .innerJoin(organizations, eq(organizations.id, invites.orgId))
    .where(and(eq(invites.tokenHash, sha256(token)), isNull(invites.usedAt), gt(invites.expiresAt, new Date())));
  if (!row) throw DEAD_LINK();
  return row;
}

/** Use a link: set the password, join the shop (invite) and log in. */
export async function useLink(db: Db, input: z.infer<typeof joinSchema>) {
  const passwordHash = await hash(input.password);
  return db.transaction(async (tx) => {
    // Marking it used and checking it is one step, so a link cannot be used twice at once.
    const [inv] = await tx.update(invites).set({ usedAt: new Date() }).where(and(eq(invites.tokenHash, sha256(input.token)), isNull(invites.usedAt), gt(invites.expiresAt, new Date()))).returning();
    if (!inv) throw DEAD_LINK();
    // The person who made the link must still be allowed to: links are only as good as their maker.
    const [maker] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, inv.orgId), eq(memberships.userId, inv.createdBy ?? inv.orgId)));
    const mayMake = (role: string) => maker?.role === "owner" || (maker?.role === "admin" && role !== "owner");
    if (!mayMake(inv.role)) throw DEAD_LINK();
    let userId = inv.userId;
    if (inv.kind === "reset") {
      const mine = await tx.select({ orgId: memberships.orgId, role: memberships.role }).from(memberships).where(eq(memberships.userId, userId!));
      if (mine.length !== 1 || mine[0]!.orgId !== inv.orgId || !mayMake(mine[0]!.role)) throw DEAD_LINK();
      await tx.update(users).set({ passwordHash }).where(eq(users.id, userId!));
      await tx.delete(sessions).where(eq(sessions.userId, userId!));
    } else {
      const [had] = await tx.select({ id: users.id, passwordHash: users.passwordHash }).from(users).where(eq(users.email, inv.email)).for("update");
      if (had) {
        // Someone taken out of their shop earlier comes back under the name their past work carries; an account in use is never touched.
        const [busy] = await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, had.id));
        if (busy) throw conflict("This e-mail already has an Ironline account");
        userId = had.id;
        // Only the last shop they were in may give them a new password; anywhere else they prove the account is theirs.
        const [left] = await tx.select({ orgId: events.orgId }).from(events).where(and(eq(events.entity, "organization"), eq(events.action, "member_removed"), sql`${events.data}->>'userId' = ${had.id}`)).orderBy(desc(events.createdAt)).limit(1);
        if (left?.orgId !== inv.orgId && !(await verify(had.passwordHash, input.password))) throw badRequest("You already have an Ironline account: enter its password", undefined, { password: "You already have an Ironline account: enter its password" });
        await tx.update(users).set({ passwordHash }).where(eq(users.id, had.id));
        await tx.delete(sessions).where(eq(sessions.userId, had.id));
      } else {
        const [u] = await tx.insert(users).values({ email: inv.email, name: inv.name, passwordHash }).returning({ id: users.id });
        userId = u!.id;
      }
      await tx.insert(memberships).values({ orgId: inv.orgId, userId: userId!, role: inv.role });
      await logEvent(tx, { orgId: inv.orgId, userId: userId!, role: inv.role as Role }, "organization", inv.orgId, "member_joined", { email: inv.email, role: inv.role });
    }
    const session = await createSession(tx, userId!, inv.orgId);
    return { ...session, userId: userId!, orgId: inv.orgId };
  });
}

/** Change your own password; other devices are logged out. */
export async function changePassword(db: Db, ctx: Ctx, input: z.infer<typeof passwordSchema>, token: string) {
  const [u] = await db.select().from(users).where(eq(users.id, ctx.userId));
  if (!u || !(await verify(u.passwordHash, input.current))) throw badRequest("The current password is not right", undefined, { current: "The current password is not right" });
  const passwordHash = await hash(input.next);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, ctx.userId));
    await tx.delete(sessions).where(and(eq(sessions.userId, ctx.userId), ne(sessions.tokenHash, sha256(token))));
    await tx.delete(invites).where(and(eq(invites.userId, ctx.userId), isNull(invites.usedAt)));
  });
}

/** The shop's name, currency and the details printed on its documents. */
export async function saveOrg(db: Db, ctx: Ctx, input: z.infer<typeof orgSchema>) {
  requireRole(ctx, ADMINS);
  const { name, currency, ...details } = input;
  await db.transaction(async (tx) => {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId)).for("update");
    await tx.update(organizations).set({ name, currency, settings: { ...org!.settings, details } }).where(eq(organizations.id, ctx.orgId));
    if (org!.currency !== currency) await logEvent(tx, ctx, "organization", ctx.orgId, "currency", { from: org!.currency, to: currency });
  });
}
