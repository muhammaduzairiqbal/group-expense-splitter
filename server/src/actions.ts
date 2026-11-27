import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const memberOut = z.object({
  id: z.number(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  profile_key: z.string(),
  role: z.string(),
  easypaisa_name: z.string(),
  easypaisa_number: z.string(),
});

const shareOut = z.object({
  id: z.number(),
  member_id: z.number(),
  member_name: z.string(),
  share_amount: z.number(),
  accept_status: z.string(),
  pay_status: z.string(),
  dispute_status: z.string(),
  net_batch: z.string(),
  /** ISO instant of the last gentle reminder for this share, null if none. */
  reminder_sent_at: z.string().nullable(),
  is_payer: z.boolean(),
});

const expenseOut = z.object({
  id: z.number(),
  title: z.string(),
  amount: z.number(),
  category: z.string(),
  /** URL of the attached receipt photo (an owned blob), "" when none. */
  receipt_url: z.string(),
  payer_member_id: z.number(),
  payer_name: z.string(),
  expense_date: z.string(),
  note: z.string(),
  status: z.string(),
  cancel_requested_by: z.number().nullable(),
  created_at: z.string(),
  shares: z.array(shareOut),
});

const groupSummaryOut = z.object({
  id: z.number(),
  name: z.string(),
  context: z.string(),
  join_code: z.string(),
  created_at: z.string(),
  member_count: z.number(),
  expense_count: z.number(),
  open_amount: z.number(),
  pending_approvals: z.number(),
  pending_join_requests: z.number(),
});

const joinRequestOut = z.object({
  id: z.number(),
  name: z.string(),
  profile_key: z.string(),
  phone: z.string(),
  created_at: z.string(),
});

const groupDetailResponse = z.object({
  group: groupSummaryOut,
  me_member_id: z.number().nullable(),
  members: z.array(memberOut),
  expenses: z.array(expenseOut),
  /** The group's own custom expense categories, on top of the built-ins. */
  custom_categories: z.array(z.string()),
  join_requests: z.array(joinRequestOut),
  balances: z.array(
    z.object({
      member_id: z.number(),
      member_name: z.string(),
      owes: z.number(),
      owed_to_them: z.number(),
      pending_approval_amount: z.number(),
      pending_approval_count: z.number(),
      payment_pending_amount: z.number(),
    }),
  ),
});

type GroupDetail = z.infer<typeof groupDetailResponse>;

/* ------------------------------ Identity ------------------------------ */
/*
 * Two kinds of identity share one `profiles` table (2026-11-27):
 *
 * 1. Local test profiles — just a name and a unique key (e.g. "uzair"), no
 *    password, no email, no verification. Kept for testing at the user's
 *    request; anyone testing here can act as any test profile.
 * 2. Real Google accounts — created only by `signInWithGoogle` after the
 *    server verifies a Google ID token (see below). The profile carries the
 *    verified Google email and the token's `sub`. A Google profile can
 *    NEVER be activated through the test-profile picker (`switchProfile`
 *    refuses it): the only way in is a freshly verified Google sign-in.
 *
 * The active profile is a single row in `sessions`. Every authorization
 * check below is enforced per profile either way: you can only ever act
 * as the member linked to the active profile.
 */

/**
 * The real Google OAuth Client ID for this app (Web application client
 * "Group Expense Splitter Web", Google Cloud project
 * group-expense-splitter-516018, authorized JavaScript origin
 * https://muse.ai). A client ID is a public identifier, not a secret —
 * no client secret exists in this app and none is needed for sign-in:
 * the browser gets an ID token from Google Identity Services and the
 * server verifies that token with Google.
 */
const GOOGLE_CLIENT_ID =
  "564274268427-p5va0tljap8bti82tmlfgp1fquei7iec.apps.googleusercontent.com";

type GoogleClaims = {
  sub: string;
  email: string;
  name: string;
};

/**
 * Verifies a Google ID token by asking Google's tokeninfo endpoint to
 * validate it (signature and expiry are checked by Google), then applies
 * the checks that bind the token to THIS app and a real, verified inbox:
 * the audience must be our Client ID, the issuer must be Google, the
 * email must be verified, and the token must not be expired. Returns the
 * identity claims, or throws a readable error — a token that fails any
 * check never signs anyone in.
 */
async function verifyGoogleIdToken(credential: string): Promise<GoogleClaims> {
  let res: Response;
  try {
    res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
    );
  } catch {
    throw new Error("Couldn't reach Google to verify the sign-in. Check your connection and try again.");
  }
  if (!res.ok) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const data: unknown = await res.json().catch(() => null);
  if (typeof data !== "object" || data === null) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const c = data as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (str(c.aud) !== GOOGLE_CLIENT_ID) {
    throw new Error("That Google sign-in was issued for a different app, so it can't be used here.");
  }
  const iss = str(c.iss);
  if (iss !== "accounts.google.com" && iss !== "https://accounts.google.com") {
    throw new Error("That sign-in didn't come from Google.");
  }
  if (c.email_verified !== "true" && c.email_verified !== true) {
    throw new Error("That Google account's email isn't verified, so it can't be used to sign in.");
  }
  const exp = Number(c.exp);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) {
    throw new Error("That Google sign-in has expired. Please sign in again.");
  }
  const sub = str(c.sub);
  const email = str(c.email).trim().toLowerCase();
  if (!sub || !email) {
    throw new Error("Google didn't return an account identity for that sign-in.");
  }
  return { sub, email, name: str(c.name).trim() || email };
}

/**
 * Verifies a Google OAuth access token (from the popup sign-in flow used
 * when Google's embedded button won't render in this window). Two checks
 * with Google itself, mirroring the ID-token path:
 *  1. tokeninfo for the access token — the token must be genuine, issued
 *     for THIS app's Client ID (audience), granted the openid/email/profile
 *     scopes, and unexpired.
 *  2. the OpenID userinfo endpoint, called with the token — returns the
 *     account identity (sub, email, name); the email must be verified.
 * Any failed check throws a readable error and signs nobody in.
 */
async function verifyGoogleAccessToken(accessToken: string): Promise<GoogleClaims> {
  let infoRes: Response;
  try {
    infoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
    );
  } catch {
    throw new Error("Couldn't reach Google to verify the sign-in. Check your connection and try again.");
  }
  if (!infoRes.ok) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const infoData: unknown = await infoRes.json().catch(() => null);
  if (typeof infoData !== "object" || infoData === null) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const info = infoData as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (str(info.aud) !== GOOGLE_CLIENT_ID) {
    throw new Error("That Google sign-in was issued for a different app, so it can't be used here.");
  }
  const scopes = str(info.scope).split(" ").filter(Boolean);
  if (!scopes.includes("openid") || !scopes.includes("email")) {
    throw new Error("That Google sign-in didn't grant access to the account identity.");
  }
  const expiresIn = Number(info.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error("That Google sign-in has expired. Please sign in again.");
  }

  let userRes: Response;
  try {
    userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error("Couldn't reach Google to verify the sign-in. Check your connection and try again.");
  }
  if (!userRes.ok) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const userData: unknown = await userRes.json().catch(() => null);
  if (typeof userData !== "object" || userData === null) {
    throw new Error("Google couldn't verify that sign-in. Please try signing in again.");
  }
  const u = userData as Record<string, unknown>;
  if (u.email_verified !== true && u.email_verified !== "true") {
    throw new Error("That Google account's email isn't verified, so it can't be used to sign in.");
  }
  const sub = str(u.sub);
  const email = str(u.email).trim().toLowerCase();
  if (!sub || !email) {
    throw new Error("Google didn't return an account identity for that sign-in.");
  }
  return { sub, email, name: str(u.name).trim() || email };
}

/**
 * Links a Google-signed-in profile to the member records that are theirs:
 * any member row carrying their verified email (added by an admin, or from
 * a join request they sent) that is not linked to a different profile yet
 * gets linked to this profile, so their groups appear the moment they sign
 * in. Rows already linked to another profile are never stolen.
 */
async function linkGoogleMembers(ctx: Ctx, profile: ProfileRow) {
  if (!profile.email) return;
  const db = ctx.db<typeof schema>();
  const memberRows = await db.select().from(schema.members);
  for (const m of memberRows) {
    if (m.email.trim().toLowerCase() !== profile.email) continue;
    if (m.profileKey === profile.key) continue;
    if (m.profileKey !== "") continue;
    await db
      .update(schema.members)
      .set({ profileKey: profile.key })
      .where(eq(schema.members.id, m.id));
  }
}

type ProfileRow = typeof schema.profiles.$inferSelect;

async function currentProfile(ctx: Ctx): Promise<ProfileRow | null> {
  const db = ctx.db<typeof schema>();
  const sessionRows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, 1))
    .limit(1);
  const key = sessionRows[0]?.profileKey ?? "";
  if (!key) return null;
  const rows = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.key, key))
    .limit(1);
  return rows[0] ?? null;
}

async function setCurrentProfileKey(ctx: Ctx, key: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, 1))
    .limit(1);
  if (rows[0]) {
    await db
      .update(schema.sessions)
      .set({ profileKey: key })
      .where(eq(schema.sessions.id, 1));
  } else {
    await db.insert(schema.sessions).values({ id: 1, profileKey: key });
  }
}

async function requireProfile(ctx: Ctx): Promise<ProfileRow> {
  const profile = await currentProfile(ctx);
  if (!profile) throw new Error("Pick or create a test profile first.");
  return profile;
}

function slugifyKey(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "user";
}

async function uniqueProfileKey(ctx: Ctx, name: string): Promise<string> {
  const db = ctx.db<typeof schema>();
  const base = slugifyKey(name);
  let candidate = base;
  let n = 2;
  for (;;) {
    const rows = await db
      .select({ id: schema.profiles.id })
      .from(schema.profiles)
      .where(eq(schema.profiles.key, candidate))
      .limit(1);
    if (rows.length === 0) return candidate;
    candidate = `${base}-${n}`;
    n += 1;
  }
}

/**
 * The active profile's own member record in a group, matched by profile key.
 * You can only ever act as yourself — the member linked to your profile.
 */
async function requireMyMember(ctx: Ctx, groupId: number) {
  const profile = await requireProfile(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.members)
    .where(eq(schema.members.groupId, groupId));
  const me = rows.find((m) => m.profileKey !== "" && m.profileKey === profile.key);
  if (!me) {
    throw new Error(
      "You're not a member of this group with this profile. Ask the group admin to add your profile, or join with the group's invite code.",
    );
  }
  return { profile, me };
}

async function requireAdmin(ctx: Ctx, groupId: number) {
  const { profile, me } = await requireMyMember(ctx, groupId);
  if (me.role !== "admin") {
    throw new Error("Only the group admin can do that.");
  }
  return { profile, me };
}

/* ----------------------------- Join codes ----------------------------- */

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function randomCode(): string {
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)] ?? "A";
  }
  return out;
}

async function uniqueJoinCode(ctx: Ctx): Promise<string> {
  const db = ctx.db<typeof schema>();
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = randomCode();
    const rows = await db
      .select({ id: schema.groups.id })
      .from(schema.groups)
      .where(eq(schema.groups.joinCode, code))
      .limit(1);
    if (rows.length === 0) return code;
  }
  return randomCode() + randomCode().slice(0, 2);
}

/** Older groups were created before invite codes existed; give them one. */
async function ensureJoinCode(
  ctx: Ctx,
  group: typeof schema.groups.$inferSelect,
): Promise<string> {
  if (group.joinCode) return group.joinCode;
  const db = ctx.db<typeof schema>();
  const code = await uniqueJoinCode(ctx);
  await db
    .update(schema.groups)
    .set({ joinCode: code })
    .where(eq(schema.groups.id, group.id));
  return code;
}

async function findGroupByCode(ctx: Ctx, rawCode: string) {
  const db = ctx.db<typeof schema>();
  const code = rawCode.trim().toUpperCase();
  if (!code) return null;
  const rows = await db
    .select()
    .from(schema.groups)
    .where(eq(schema.groups.joinCode, code))
    .limit(1);
  return rows[0] ?? null;
}

/* ---------------------------- Group detail ---------------------------- */

async function loadGroupDetail(
  ctx: Ctx,
  groupId: number,
  viewerKey: string | null,
): Promise<GroupDetail | null> {
  const db = ctx.db<typeof schema>();
  const groupRows = await db
    .select()
    .from(schema.groups)
    .where(eq(schema.groups.id, groupId))
    .limit(1);
  const group = groupRows[0];
  if (!group) return null;
  const joinCode = await ensureJoinCode(ctx, group);

  const memberRows = await db
    .select()
    .from(schema.members)
    .where(eq(schema.members.groupId, groupId))
    .orderBy(asc(schema.members.id));
  const memberName = new Map(memberRows.map((m) => [m.id, m.name]));

  const me = viewerKey
    ? memberRows.find((m) => m.profileKey !== "" && m.profileKey === viewerKey)
    : undefined;
  const viewerIsAdmin = me?.role === "admin";

  const pendingRequestRows = viewerIsAdmin
    ? await db
        .select()
        .from(schema.joinRequests)
        .where(eq(schema.joinRequests.groupId, groupId))
        .orderBy(asc(schema.joinRequests.id))
    : [];
  const pendingRequests = pendingRequestRows.filter((r) => r.status === "pending");

  const expenseRows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.groupId, groupId))
    .orderBy(desc(schema.expenses.id));

  const expenses: z.infer<typeof expenseOut>[] = [];
  let openAmount = 0;
  let pendingApprovals = 0;

  const balanceMap = new Map<
    number,
    {
      owes: number;
      owed_to_them: number;
      pending_approval_amount: number;
      pending_approval_count: number;
      payment_pending_amount: number;
    }
  >();
  for (const m of memberRows) {
    balanceMap.set(m.id, {
      owes: 0,
      owed_to_them: 0,
      pending_approval_amount: 0,
      pending_approval_count: 0,
      payment_pending_amount: 0,
    });
  }

  for (const exp of expenseRows) {
    const shareRows = await db
      .select()
      .from(schema.expenseShares)
      .where(eq(schema.expenseShares.expenseId, exp.id))
      .orderBy(asc(schema.expenseShares.id));
    const shares = shareRows.map((s) => ({
      id: s.id,
      member_id: s.memberId,
      member_name: memberName.get(s.memberId) ?? "Member",
      share_amount: s.shareAmount,
      accept_status: s.acceptStatus,
      pay_status: s.payStatus,
      dispute_status: s.disputeStatus,
      net_batch: s.netBatch,
      reminder_sent_at: s.reminderSentAt ? s.reminderSentAt.toISOString() : null,
      is_payer: s.memberId === exp.payerMemberId,
    }));
    expenses.push({
      id: exp.id,
      title: exp.title,
      amount: exp.amount,
      category: exp.category,
      receipt_url: exp.receiptBlobKey
        ? await ctx.blobs.getUrl(exp.receiptBlobKey)
        : "",
      payer_member_id: exp.payerMemberId,
      payer_name: memberName.get(exp.payerMemberId) ?? "Member",
      expense_date: exp.expenseDate,
      note: exp.note,
      status: exp.status,
      cancel_requested_by: exp.cancelRequestedBy ?? null,
      created_at: exp.createdAt.toISOString(),
      shares,
    });

    if (exp.status === "cancelled") continue;
    for (const s of shareRows) {
      if (s.memberId === exp.payerMemberId) continue;
      const bal = balanceMap.get(s.memberId);
      const payerBal = balanceMap.get(exp.payerMemberId);
      if (s.acceptStatus === "pending") {
        pendingApprovals += 1;
        if (bal) {
          bal.pending_approval_amount += s.shareAmount;
          bal.pending_approval_count += 1;
        }
      } else if (s.acceptStatus === "accepted" && s.payStatus !== "paid") {
        openAmount += s.shareAmount;
        if (bal) bal.owes += s.shareAmount;
        if (payerBal) payerBal.owed_to_them += s.shareAmount;
        if (s.payStatus === "pending_confirmation" && bal) {
          bal.payment_pending_amount += s.shareAmount;
        }
      }
    }
  }

  return {
    group: {
      id: group.id,
      name: group.name,
      context: group.context,
      join_code: joinCode,
      created_at: group.createdAt.toISOString(),
      member_count: memberRows.length,
      expense_count: expenseRows.filter((e) => e.status !== "cancelled").length,
      open_amount: openAmount,
      pending_approvals: pendingApprovals,
      pending_join_requests: pendingRequests.length,
    },
    me_member_id: me?.id ?? null,
    custom_categories: (
      await db
        .select()
        .from(schema.categories)
        .where(eq(schema.categories.groupId, groupId))
        .orderBy(asc(schema.categories.id))
    ).map((c) => c.name),
    members: memberRows.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      phone: m.phone,
      profile_key: m.profileKey,
      role: m.role,
      easypaisa_name: m.easypaisaName,
      easypaisa_number: m.easypaisaNumber,
    })),
    expenses,
    join_requests: pendingRequests.map((r) => ({
      id: r.id,
      name: r.name,
      profile_key: r.profileKey,
      phone: r.phone,
      created_at: r.createdAt.toISOString(),
    })),
    balances: memberRows.map((m) => {
      const b = balanceMap.get(m.id) ?? {
        owes: 0,
        owed_to_them: 0,
        pending_approval_amount: 0,
        pending_approval_count: 0,
        payment_pending_amount: 0,
      };
      return { member_id: m.id, member_name: m.name, ...b };
    }),
  };
}

async function getShareAndExpense(ctx: Ctx, shareId: number) {
  const db = ctx.db<typeof schema>();
  const shareRows = await db
    .select()
    .from(schema.expenseShares)
    .where(eq(schema.expenseShares.id, shareId))
    .limit(1);
  const share = shareRows[0];
  if (!share) throw new Error("That share no longer exists.");
  const expRows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.id, share.expenseId))
    .limit(1);
  const expense = expRows[0];
  if (!expense) throw new Error("That expense no longer exists.");
  if (expense.status === "cancelled") throw new Error("This expense has been cancelled.");
  return { share, expense };
}

/**
 * Finds the open net-settlement batch between two members of a group: the
 * shares (in both directions) that one net payment flipped to
 * pending_confirmation together. The batch id is
 * "{debtorMemberId}:{creditorMemberId}:{ts}" — the debtor sent the payment,
 * only the creditor may confirm or reject it. Returns null when no net
 * payment between the pair is waiting.
 */
async function loadNetBatch(
  ctx: Ctx,
  groupId: number,
  memberA: number,
  memberB: number,
) {
  const db = ctx.db<typeof schema>();
  const expRows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.groupId, groupId));
  type ShareRow = typeof schema.expenseShares.$inferSelect;
  const shares: ShareRow[] = [];
  for (const exp of expRows) {
    if (exp.status === "cancelled") continue;
    if (exp.payerMemberId !== memberA && exp.payerMemberId !== memberB) continue;
    const shareRows = await db
      .select()
      .from(schema.expenseShares)
      .where(eq(schema.expenseShares.expenseId, exp.id));
    for (const s of shareRows) {
      if (s.netBatch === "" || s.payStatus !== "pending_confirmation") continue;
      // Settle-up plan batches ("plan:…") can include shares between this
      // pair when a chain passes through it, but they are answered from the
      // Settle-up plan, never as a pair net payment.
      if (s.netBatch.startsWith("plan:")) continue;
      const involvesPair =
        (s.memberId === memberA && exp.payerMemberId === memberB) ||
        (s.memberId === memberB && exp.payerMemberId === memberA);
      if (involvesPair) shares.push(s);
    }
  }
  const first = shares[0];
  if (!first) return null;
  const [debtorRaw, creditorRaw] = first.netBatch.split(":");
  const debtorId = Number(debtorRaw);
  const creditorId = Number(creditorRaw);
  if (!Number.isFinite(debtorId) || !Number.isFinite(creditorId)) return null;
  const debtorOwes = shares
    .filter((s) => s.memberId === debtorId)
    .reduce((sum, s) => sum + s.shareAmount, 0);
  const creditorOwes = shares
    .filter((s) => s.memberId === creditorId)
    .reduce((sum, s) => sum + s.shareAmount, 0);
  return {
    shares,
    debtorId,
    creditorId,
    net: debtorOwes - creditorOwes,
    cancelled: Math.min(debtorOwes, creditorOwes),
  };
}

/* --------------------------- Settle-up plan --------------------------- */
/*
 * The Settle-up plan (Balances tab) works out the fewest payments that
 * clear the whole group, rerouting debts through other members when that
 * saves a payment: Sara owes Uzair Rs. 200 and Uzair owes Bilal Rs. 200
 * becomes one payment, Sara → Bilal Rs. 200. Executing one plan payment
 * flips every share along the chain(s) it settles to Payment pending under
 * one batch id, "plan:{payerMemberId}:{receiverMemberId}:{ts}", in the
 * same net_batch column pair settlements use (see the schema comment).
 * Only accepted, not-yet-sent shares take part — a share waiting for
 * approval is not a debt yet, a declined share never counts, and a share
 * whose payment is already on its way keeps its own flow. The receiver
 * confirms the plan amount once and every share in the batch becomes Paid;
 * a rejection sends them all back to unpaid.
 */

type ShareRow = typeof schema.expenseShares.$inferSelect;

/**
 * Every share that can still be settled by a plan payment: accepted,
 * unpaid, not already riding on a batch, on a live expense, with the
 * expense's payer alongside (a share is a debt from its member to the
 * expense's payer).
 */
async function loadOpenSharePool(ctx: Ctx, groupId: number) {
  const db = ctx.db<typeof schema>();
  const expRows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.groupId, groupId));
  const pool: { share: ShareRow; payerId: number }[] = [];
  for (const exp of expRows) {
    if (exp.status === "cancelled") continue;
    const shareRows = await db
      .select()
      .from(schema.expenseShares)
      .where(eq(schema.expenseShares.expenseId, exp.id))
      .orderBy(asc(schema.expenseShares.id));
    for (const s of shareRows) {
      if (s.memberId === exp.payerMemberId) continue;
      if (s.acceptStatus !== "accepted" || s.payStatus !== "unpaid" || s.netBatch !== "") {
        continue;
      }
      pool.push({ share: s, payerId: exp.payerMemberId });
    }
  }
  return pool;
}

/**
 * Pushes up to `target` rupees of flow from source to sink through the
 * netted debt graph (capacities keyed "debtorId->creditorId") and returns
 * the flow carried by each edge. Plain augmenting-path search — groups are
 * small and every amount is a whole rupee, so this is exact.
 */
function computeFlow(
  memberIds: number[],
  cap: Map<string, number>,
  source: number,
  sink: number,
  target: number,
): { flows: Map<string, number>; total: number } {
  const key = (a: number, b: number) => `${a}->${b}`;
  const residual = new Map<string, number>();
  for (const [k, v] of cap) residual.set(k, v);
  const flow = new Map<string, number>();
  const ordered = [...memberIds].sort((a, b) => a - b);
  let sent = 0;
  while (sent < target) {
    // BFS for the shortest augmenting path, neighbours in member-id order
    // so the chosen chains are deterministic.
    const prev = new Map<number, number>();
    prev.set(source, source);
    const queue: number[] = [source];
    let head = 0;
    while (head < queue.length && !prev.has(sink)) {
      const u = queue[head];
      head += 1;
      if (u == null) break;
      for (const v of ordered) {
        if (prev.has(v)) continue;
        if ((residual.get(key(u, v)) ?? 0) <= 0) continue;
        prev.set(v, u);
        queue.push(v);
        if (v === sink) break;
      }
    }
    if (!prev.has(sink)) break;
    // Bottleneck along the path, capped by what is still needed.
    let bottleneck = target - sent;
    let node = sink;
    while (node !== source) {
      const p = prev.get(node);
      if (p == null) break;
      bottleneck = Math.min(bottleneck, residual.get(key(p, node)) ?? 0);
      node = p;
    }
    if (bottleneck <= 0) break;
    node = sink;
    while (node !== source) {
      const p = prev.get(node);
      if (p == null) break;
      residual.set(key(p, node), (residual.get(key(p, node)) ?? 0) - bottleneck);
      residual.set(key(node, p), (residual.get(key(node, p)) ?? 0) + bottleneck);
      if (cap.has(key(p, node))) {
        flow.set(key(p, node), (flow.get(key(p, node)) ?? 0) + bottleneck);
      } else if (cap.has(key(node, p))) {
        flow.set(key(node, p), (flow.get(key(node, p)) ?? 0) - bottleneck);
      }
      node = p;
    }
    sent += bottleneck;
  }
  return { flows: flow, total: sent };
}

/**
 * Finds the shares riding on one settle-up plan batch and works out the
 * amount that actually changed hands: everything that reduced the payer's
 * net position — their own flipped shares, minus flipped shares owed TO
 * them (those were settled by the chain, not by cash to them).
 */
async function loadPlanBatch(ctx: Ctx, groupId: number, batch: string) {
  const parts = batch.split(":");
  if (parts.length !== 4 || parts[0] !== "plan") return null;
  const payerId = Number(parts[1]);
  const receiverId = Number(parts[2]);
  if (!Number.isFinite(payerId) || !Number.isFinite(receiverId)) return null;
  const db = ctx.db<typeof schema>();
  const expRows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.groupId, groupId));
  const payerByExpense = new Map(expRows.map((e) => [e.id, e.payerMemberId]));
  const shares: ShareRow[] = [];
  for (const exp of expRows) {
    if (exp.status === "cancelled") continue;
    const shareRows = await db
      .select()
      .from(schema.expenseShares)
      .where(eq(schema.expenseShares.expenseId, exp.id));
    for (const s of shareRows) {
      if (s.netBatch === batch && s.payStatus === "pending_confirmation") {
        shares.push(s);
      }
    }
  }
  if (shares.length === 0) return null;
  let total = 0;
  for (const s of shares) {
    if (s.memberId === payerId) total += s.shareAmount;
    else if (payerByExpense.get(s.expenseId) === payerId) total -= s.shareAmount;
  }
  return { shares, payerId, receiverId, total };
}

const okResponse = z.object({ ok: z.literal(true), group_id: z.number() });

const pairPaymentResponse = z.object({
  ok: z.literal(true),
  group_id: z.number(),
  share_count: z.number(),
  total: z.number(),
});

const netPaymentResponse = z.object({
  ok: z.literal(true),
  group_id: z.number(),
  share_count: z.number(),
  /** The net amount that actually changes hands (the difference). */
  total: z.number(),
  /** How much of the two gross totals cancelled against each other. */
  cancelled_amount: z.number(),
  /** True when the two sides cancelled out exactly and no payment was needed. */
  settled: z.boolean(),
});

/* --------------------- Categories & split amounts --------------------- */

const BUILTIN_CATEGORIES = ["Food", "Petrol", "Hotel", "Tickets", "Other"];

/** A category is usable on an expense when it is a built-in or one of the
 * group's own custom categories. */
async function requireCategory(ctx: Ctx, groupId: number, category: string) {
  if (BUILTIN_CATEGORIES.includes(category)) return;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.categories)
    .where(eq(schema.categories.groupId, groupId));
  if (!rows.some((r) => r.name === category)) {
    throw new Error(
      "That category isn't in this group yet — add it as a custom category first.",
    );
  }
}

type SplitInput = {
  amount: number;
  payerId: number;
  mode: "equal" | "exact" | "percent";
  memberIds: number[];
  splitValues: { memberId: number; value: number }[];
  validIds: Set<number>;
};

/**
 * Works out each involved member's share of an expense, payer first.
 * - equal: the existing rule — whole rupees shared evenly, remainder
 *   rupees go to the first shares in line.
 * - exact: the per-person amounts as given; they must add up to the total.
 * - percent: per-person percentages that must add up to 100; amounts are
 *   floored and the leftover rupees go to the largest fractional parts,
 *   so the shares still add up to the total exactly.
 */
function computeShareAmounts(input: SplitInput): { memberId: number; amount: number }[] {
  const { amount, payerId, validIds } = input;
  if (input.mode === "equal") {
    const picked = [...new Set(input.memberIds)].filter((id) => validIds.has(id));
    const ordered = [payerId, ...picked.filter((id) => id !== payerId)];
    const n = ordered.length;
    const base = Math.floor(amount / n);
    const remainder = amount - base * n;
    return ordered.map((memberId, i) => ({
      memberId,
      amount: base + (i < remainder ? 1 : 0),
    }));
  }
  const seen = new Set<number>();
  const entries = input.splitValues.filter((v) => {
    if (!validIds.has(v.memberId) || seen.has(v.memberId)) return false;
    seen.add(v.memberId);
    return true;
  });
  if (!entries.some((v) => v.memberId === payerId)) {
    entries.unshift({ memberId: payerId, value: 0 });
  }
  if (input.mode === "exact") {
    const sum = entries.reduce((s, v) => s + v.value, 0);
    if (sum !== amount) {
      throw new Error(
        `The per-person amounts add up to Rs. ${sum.toLocaleString()}, but the expense total is Rs. ${amount.toLocaleString()} — they have to match exactly.`,
      );
    }
    return entries.map((v) => ({ memberId: v.memberId, amount: v.value }));
  }
  const pctSum = entries.reduce((s, v) => s + v.value, 0);
  if (pctSum !== 100) {
    throw new Error(
      `The percentages add up to ${pctSum}% — they have to add up to exactly 100%.`,
    );
  }
  const parts = entries.map((v) => {
    const exact = (amount * v.value) / 100;
    return { memberId: v.memberId, amount: Math.floor(exact), frac: exact - Math.floor(exact) };
  });
  let left = amount - parts.reduce((s, p) => s + p.amount, 0);
  for (const p of [...parts].sort((a, b) => b.frac - a.frac)) {
    if (left <= 0) break;
    p.amount += 1;
    left -= 1;
  }
  return parts.map((p) => ({ memberId: p.memberId, amount: p.amount }));
}

/** Decodes a base64 string (no data: prefix) into bytes for blob storage. */
function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const planPaymentResponse = z.object({
  ok: z.literal(true),
  group_id: z.number(),
  share_count: z.number(),
  /** The plan amount that changed hands (the net the receiver confirms). */
  total: z.number(),
  /** True once the receiver has confirmed and every share is Paid. */
  settled: z.boolean(),
});

const profileOut = z.object({
  id: z.number(),
  key: z.string(),
  name: z.string(),
  /** Verified Google email; "" for local test profiles. */
  email: z.string(),
  /** True when this profile is a real Google account (signed in with a
   * verified Google ID token), false for a local test profile. */
  google_linked: z.boolean(),
});

const profileResponse = z.object({
  profile: profileOut.nullable(),
});

function toProfileOut(row: ProfileRow): z.infer<typeof profileOut> {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    email: row.email,
    google_linked: row.googleSub !== "",
  };
}

/**
 * Shared finish for every verified Google sign-in (ID token from the
 * embedded button, or access token from the popup flow): find the profile
 * for this Google account — by Google subject id first, then by verified
 * email — or create it, refresh the stored identity from the verified
 * claims, link member records carrying that email, and make the profile
 * the active one.
 */
async function completeGoogleSignIn(
  ctx: Ctx,
  claims: GoogleClaims,
): Promise<z.infer<typeof profileResponse>> {
  const db = ctx.db<typeof schema>();
  const all = await db
    .select()
    .from(schema.profiles)
    .orderBy(asc(schema.profiles.id));
  let profile =
    all.find((p) => p.googleSub !== "" && p.googleSub === claims.sub) ??
    all.find((p) => p.email !== "" && p.email === claims.email);
  if (profile) {
    // Keep the stored identity in step with the verified token (a
    // Google display name can change; the sub never does).
    if (
      profile.googleSub !== claims.sub ||
      profile.email !== claims.email ||
      profile.name !== claims.name
    ) {
      await db
        .update(schema.profiles)
        .set({ googleSub: claims.sub, email: claims.email, name: claims.name })
        .where(eq(schema.profiles.id, profile.id));
      profile = { ...profile, googleSub: claims.sub, email: claims.email, name: claims.name };
    }
  } else {
    const key = await uniqueProfileKey(ctx, claims.name);
    const result = await db
      .insert(schema.profiles)
      .values({ key, name: claims.name, email: claims.email, googleSub: claims.sub })
      .returning();
    const inserted = result[0];
    if (!inserted) throw new Error("Could not create your account profile.");
    profile = inserted;
  }
  await linkGoogleMembers(ctx, profile);
  await setCurrentProfileKey(ctx, profile.key);
  ctx.invalidateQueries();
  return { profile: toProfileOut(profile) };
}

export const Actions = {
  getProfile: defineAction({
    description: "Returns the currently active profile — a real Google account (with its verified email and google_linked true) or a local test profile — or null when nobody is signed in.",
    request: z.object({}),
    response: profileResponse,
    async handler(ctx): Promise<z.infer<typeof profileResponse>> {
      const row = await currentProfile(ctx);
      return { profile: row ? toProfileOut(row) : null };
    },
  }),

  listProfiles: defineAction({
    description: "Lists all local test profiles that exist in this app, so the user can pick one to act as or link a member to one.",
    request: z.object({}),
    response: z.object({ profiles: z.array(profileOut) }),
    async handler(ctx): Promise<{ profiles: z.infer<typeof profileOut>[] }> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.profiles)
        .orderBy(asc(schema.profiles.id));
      return { profiles: rows.map(toProfileOut) };
    },
  }),

  createProfile: defineAction({
    description:
      "Creates a new local test profile from just a name — no email, password, or code — gives it a unique key, and makes it the active profile.",
    request: z.object({
      name: z.string().trim().min(1).max(60),
    }),
    response: profileResponse,
    async handler(ctx, args): Promise<z.infer<typeof profileResponse>> {
      const db = ctx.db<typeof schema>();
      const key = await uniqueProfileKey(ctx, args.name);
      const result = await db
        .insert(schema.profiles)
        .values({ key, name: args.name })
        .returning();
      const inserted = result[0];
      if (!inserted) throw new Error("Could not create the profile.");
      await setCurrentProfileKey(ctx, key);
      ctx.invalidateQueries();
      return { profile: toProfileOut(inserted) };
    },
  }),

  switchProfile: defineAction({
    description: "Makes an existing local test profile the active one, so the user acts as that profile. Test profiles only — there is no password. A Google-linked profile can never be activated this way; it requires a real Google sign-in.",
    request: z.object({
      profileId: z.number().int().positive(),
    }),
    response: profileResponse,
    async handler(ctx, args): Promise<z.infer<typeof profileResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.profiles)
        .where(eq(schema.profiles.id, args.profileId))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("That profile no longer exists.");
      if (row.googleSub !== "") {
        throw new Error(
          "That's a Google account — use “Sign in with Google” to sign in as them. Test profiles can't act for a Google account.",
        );
      }
      await setCurrentProfileKey(ctx, row.key);
      ctx.invalidateQueries();
      return { profile: toProfileOut(row) };
    },
  }),

  signInWithGoogle: defineAction({
    description:
      "Signs in with a real Google account. Takes the ID token credential returned by Google Identity Services in the browser, verifies it with Google (audience must be this app's Client ID, issuer Google, email verified, not expired), then finds or creates the profile for that Google account (matched by Google subject id, then by verified email), links any member records carrying that email to the profile, and makes it the active profile.",
    request: z.object({
      credential: z.string().trim().min(1).max(8192),
    }),
    response: profileResponse,
    async handler(ctx, args): Promise<z.infer<typeof profileResponse>> {
      const claims = await verifyGoogleIdToken(args.credential);
      return completeGoogleSignIn(ctx, claims);
    },
  }),

  signInWithGoogleToken: defineAction({
    description:
      "Signs in with a real Google account using an OAuth access token from Google's popup sign-in flow (the fallback used when Google's embedded button won't render in this window). The token is verified with Google twice — tokeninfo must show this app's Client ID as audience with the openid/email scopes and time left, and the OpenID userinfo endpoint must return a verified email — then the same find-or-create profile, member linking, and activation as signInWithGoogle runs.",
    request: z.object({
      accessToken: z.string().trim().min(1).max(8192),
    }),
    response: profileResponse,
    async handler(ctx, args): Promise<z.infer<typeof profileResponse>> {
      const claims = await verifyGoogleAccessToken(args.accessToken);
      return completeGoogleSignIn(ctx, claims);
    },
  }),

  clearProfile: defineAction({
    description: "Clears the active test profile, returning to the profile picker. The profiles themselves are kept.",
    request: z.object({}),
    response: profileResponse,
    async handler(ctx): Promise<z.infer<typeof profileResponse>> {
      await setCurrentProfileKey(ctx, "");
      ctx.invalidateQueries();
      return { profile: null };
    },
  }),

  listGroups: defineAction({
    description: "Lists only the expense groups the active profile is a member of, with member counts, open amounts, and pending approvals. Groups the profile has not joined are never listed.",
    request: z.object({}),
    response: z.object({ groups: z.array(groupSummaryOut) }),
    async handler(ctx): Promise<{ groups: z.infer<typeof groupSummaryOut>[] }> {
      const db = ctx.db<typeof schema>();
      const profile = await currentProfile(ctx);
      if (!profile) return { groups: [] };
      const rows = await db
        .select()
        .from(schema.groups)
        .orderBy(desc(schema.groups.id));
      const groups: z.infer<typeof groupSummaryOut>[] = [];
      for (const g of rows) {
        // Privacy: a group is visible only to its members. Membership is
        // matched by the active profile's key against the member record.
        const memberRows = await db
          .select()
          .from(schema.members)
          .where(eq(schema.members.groupId, g.id));
        const isMember = memberRows.some(
          (m) => m.profileKey !== "" && m.profileKey === profile.key,
        );
        if (!isMember) continue;
        const detail = await loadGroupDetail(ctx, g.id, profile.key);
        if (detail) groups.push(detail.group);
      }
      return { groups };
    },
  }),

  createGroup: defineAction({
    description:
      "Creates a new expense group for any occasion (hotel dinner, university, trip, or anything else). The creator's active profile becomes the group admin and first member, and the group gets an invite code others can use to request to join.",
    request: z.object({
      name: z.string().trim().min(1).max(80),
      context: z.string().trim().max(120).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const profile = await requireProfile(ctx);
      const db = ctx.db<typeof schema>();
      const joinCode = await uniqueJoinCode(ctx);
      const result = await db
        .insert(schema.groups)
        .values({ name: args.name, context: args.context, joinCode })
        .returning({ id: schema.groups.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Could not create the group.");
      await db.insert(schema.members).values({
        groupId: inserted.id,
        name: profile.name,
        email: profile.email,
        phone: "",
        profileKey: profile.key,
        role: "admin",
      });
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteGroup: defineAction({
    description: "Deletes a group together with its members, expenses, shares, and join requests. Only the group admin can do this.",
    request: z.object({ groupId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireAdmin(ctx, args.groupId);
      const db = ctx.db<typeof schema>();
      const expRows = await db
        .select({ id: schema.expenses.id })
        .from(schema.expenses)
        .where(eq(schema.expenses.groupId, args.groupId));
      for (const e of expRows) {
        await db.delete(schema.expenseShares).where(eq(schema.expenseShares.expenseId, e.id));
      }
      await db.delete(schema.expenses).where(eq(schema.expenses.groupId, args.groupId));
      await db.delete(schema.categories).where(eq(schema.categories.groupId, args.groupId));
      await db.delete(schema.joinRequests).where(eq(schema.joinRequests.groupId, args.groupId));
      await db.delete(schema.members).where(eq(schema.members.groupId, args.groupId));
      await db.delete(schema.groups).where(eq(schema.groups.id, args.groupId));
      ctx.invalidateQueries();
      return { ok: true, group_id: args.groupId };
    },
  }),

  getGroup: defineAction({
    description: "Returns one group with its members, expenses, shares, per-member balances, the active profile's own member id, and (for the admin) pending join requests. Only members of the group can open it; non-members get an error and see none of its expenses, members, or balances.",
    request: z.object({ groupId: z.number().int().positive() }),
    response: groupDetailResponse,
    async handler(ctx, args): Promise<GroupDetail> {
      // Privacy: membership is required to see anything inside a group.
      // requireMyMember throws for profiles that are not members.
      const { profile } = await requireMyMember(ctx, args.groupId);
      const detail = await loadGroupDetail(ctx, args.groupId, profile.key);
      if (!detail) throw new Error("That group no longer exists.");
      return detail;
    },
  }),

  /* --------------------------- Join by code --------------------------- */

  previewJoinCode: defineAction({
    description:
      "Looks up a group by its invite code so someone who received the code can see which group they are about to request to join, and whether they are already a member or already have a request waiting. Only the group name and member count are shown — never its expenses or balances. If the group has members not yet linked to any profile, their names are listed so the invited person can claim their own spot with the code as proof of invitation.",
    request: z.object({ joinCode: z.string().trim().min(1).max(12) }),
    response: z.object({
      found: z.boolean(),
      group_name: z.string(),
      member_count: z.number(),
      already_member: z.boolean(),
      request_pending: z.boolean(),
      claimable_members: z.array(
        z.object({ id: z.number(), name: z.string(), phone: z.string() }),
      ),
    }),
    async handler(ctx, args) {
      const profile = await requireProfile(ctx);
      const group = await findGroupByCode(ctx, args.joinCode);
      if (!group) {
        return {
          found: false,
          group_name: "",
          member_count: 0,
          already_member: false,
          request_pending: false,
          claimable_members: [],
        };
      }
      const db = ctx.db<typeof schema>();
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, group.id));
      const alreadyMember = memberRows.some(
        (m) => m.profileKey !== "" && m.profileKey === profile.key,
      );
      const requestRows = await db
        .select()
        .from(schema.joinRequests)
        .where(eq(schema.joinRequests.groupId, group.id));
      const requestPending = requestRows.some(
        (r) => r.status === "pending" && r.profileKey !== "" && r.profileKey === profile.key,
      );
      return {
        found: true,
        group_name: group.name,
        member_count: memberRows.length,
        already_member: alreadyMember,
        request_pending: requestPending,
        claimable_members: alreadyMember
          ? []
          : memberRows
              .filter((m) => m.profileKey === "")
              .map((m) => ({ id: m.id, name: m.name, phone: m.phone })),
      };
    },
  }),

  requestToJoin: defineAction({
    description:
      "Sends a join request to the group behind an invite code, from the active profile. The request waits until the group admin approves it; only then does the requester become a member.",
    request: z.object({
      joinCode: z.string().trim().min(1).max(12),
      name: z.string().trim().min(1).max(60),
      phone: z.string().trim().max(20).default(""),
    }),
    response: z.object({
      ok: z.literal(true),
      group_id: z.number(),
      group_name: z.string(),
    }),
    async handler(ctx, args) {
      const profile = await requireProfile(ctx);
      const group = await findGroupByCode(ctx, args.joinCode);
      if (!group) {
        throw new Error("No group found with that code. Check the code and try again.");
      }
      const db = ctx.db<typeof schema>();
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, group.id));
      if (
        memberRows.some((m) => m.profileKey !== "" && m.profileKey === profile.key)
      ) {
        throw new Error("You're already a member of this group.");
      }
      const requestRows = await db
        .select()
        .from(schema.joinRequests)
        .where(eq(schema.joinRequests.groupId, group.id));
      if (
        requestRows.some(
          (r) => r.status === "pending" && r.profileKey !== "" && r.profileKey === profile.key,
        )
      ) {
        throw new Error("Your request is already waiting for the group admin to approve it.");
      }
      await db.insert(schema.joinRequests).values({
        groupId: group.id,
        name: args.name,
        email: profile.email,
        phone: args.phone,
        profileKey: profile.key,
        status: "pending",
      });
      ctx.invalidateQueries();
      return { ok: true as const, group_id: group.id, group_name: group.name };
    },
  }),

  respondToJoinRequest: defineAction({
    description:
      "The group admin approves or rejects a pending join request. Approving adds the requester as a member of the group, linked to the profile they requested with.",
    request: z.object({
      requestId: z.number().int().positive(),
      approve: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.joinRequests)
        .where(eq(schema.joinRequests.id, args.requestId))
        .limit(1);
      const request = rows[0];
      if (!request) throw new Error("That join request no longer exists.");
      await requireAdmin(ctx, request.groupId);
      if (request.status !== "pending") {
        throw new Error("This request was already answered.");
      }
      if (args.approve) {
        const memberRows = await db
          .select()
          .from(schema.members)
          .where(eq(schema.members.groupId, request.groupId));
        const alreadyMember =
          request.profileKey !== "" &&
          memberRows.some(
            (m) => m.profileKey !== "" && m.profileKey === request.profileKey,
          );
        if (!alreadyMember) {
          await db.insert(schema.members).values({
            groupId: request.groupId,
            name: request.name,
            email: request.email,
            phone: request.phone,
            profileKey: request.profileKey,
            role: "member",
          });
        }
        await db
          .update(schema.joinRequests)
          .set({ status: "approved" })
          .where(eq(schema.joinRequests.id, args.requestId));
      } else {
        await db
          .update(schema.joinRequests)
          .set({ status: "rejected" })
          .where(eq(schema.joinRequests.id, args.requestId));
      }
      ctx.invalidateQueries();
      return { ok: true, group_id: request.groupId };
    },
  }),

  claimMember: defineAction({
    description:
      "Links the active profile to an existing member record that is not linked to any profile yet (for example a member the admin added by phone only). After claiming, that member is you: you act as them and nobody else can claim them.",
    request: z.object({ memberId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const profile = await requireProfile(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.id, args.memberId))
        .limit(1);
      const member = rows[0];
      if (!member) throw new Error("That member no longer exists.");
      if (member.profileKey !== "") {
        throw new Error("That member is already linked to a profile.");
      }
      const groupMembers = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, member.groupId));
      if (
        groupMembers.some((m) => m.profileKey !== "" && m.profileKey === profile.key)
      ) {
        throw new Error("You're already a member of this group with this profile.");
      }
      await db
        .update(schema.members)
        .set({ profileKey: profile.key })
        .where(eq(schema.members.id, args.memberId));
      ctx.invalidateQueries();
      return { ok: true, group_id: member.groupId };
    },
  }),

  /* ------------------------------ Members ------------------------------ */

  addMember: defineAction({
    description: "The group admin adds a member directly by name, optionally linked to an existing profile so that profile acts as this member, plus an optional email (a member added with a Google account's email is linked to that account automatically — at once if they have already signed in with Google, or when they sign in), an optional phone number, and Easypaisa details for receiving payments.",
    request: z.object({
      groupId: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
      profileKey: z.string().trim().max(40).default(""),
      email: z.string().trim().max(120).default(""),
      phone: z.string().trim().max(20).default(""),
      easypaisaName: z.string().trim().max(60).default(""),
      easypaisaNumber: z.string().trim().max(20).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.groupId);
      const db = ctx.db<typeof schema>();
      const email = args.email.toLowerCase();
      let profileKey = args.profileKey;
      // A member added by email links straight to that email's Google
      // profile when one exists; if they sign in later, signInWithGoogle
      // links this row then (linkGoogleMembers matches on email).
      if (!profileKey && email) {
        const profileRows = await db.select().from(schema.profiles);
        const match = profileRows.find(
          (p) => p.googleSub !== "" && p.email === email,
        );
        if (match) profileKey = match.key;
      }
      if (profileKey) {
        const profileRows = await db
          .select({ id: schema.profiles.id })
          .from(schema.profiles)
          .where(eq(schema.profiles.key, profileKey))
          .limit(1);
        if (profileRows.length === 0) {
          throw new Error("That profile doesn't exist.");
        }
        const memberRows = await db
          .select()
          .from(schema.members)
          .where(eq(schema.members.groupId, args.groupId));
        if (
          memberRows.some(
            (m) => m.profileKey !== "" && m.profileKey === profileKey,
          )
        ) {
          throw new Error("That profile is already a member of this group.");
        }
      }
      const result = await db
        .insert(schema.members)
        .values({
          groupId: args.groupId,
          name: args.name,
          email,
          phone: args.phone,
          profileKey,
          role: "member",
          easypaisaName: args.easypaisaName,
          easypaisaNumber: args.easypaisaNumber,
        })
        .returning({ id: schema.members.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Could not add the member.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateMember: defineAction({
    description: "Updates a member's name, phone, or Easypaisa payment details. A member can update their own record; the group admin can update anyone's.",
    request: z.object({
      memberId: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
      phone: z.string().trim().max(20).default(""),
      easypaisaName: z.string().trim().max(60).default(""),
      easypaisaNumber: z.string().trim().max(20).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.id, args.memberId))
        .limit(1);
      const member = rows[0];
      if (!member) throw new Error("That member no longer exists.");
      const { me } = await requireMyMember(ctx, member.groupId);
      if (me.id !== member.id && me.role !== "admin") {
        throw new Error("You can only edit your own details.");
      }
      await db
        .update(schema.members)
        .set({
          name: args.name,
          phone: args.phone,
          easypaisaName: args.easypaisaName,
          easypaisaNumber: args.easypaisaNumber,
        })
        .where(eq(schema.members.id, args.memberId));
      ctx.invalidateQueries();
      return { ok: true, group_id: member.groupId };
    },
  }),

  removeMember: defineAction({
    description: "The group admin removes a member who is not part of any expense in the group. The admin themselves cannot be removed.",
    request: z.object({ memberId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.id, args.memberId))
        .limit(1);
      const member = rows[0];
      if (!member) throw new Error("That member no longer exists.");
      await requireAdmin(ctx, member.groupId);
      if (member.role === "admin") {
        throw new Error("The group admin can't be removed from the group.");
      }
      const shareRows = await db
        .select({ id: schema.expenseShares.id })
        .from(schema.expenseShares)
        .where(eq(schema.expenseShares.memberId, args.memberId))
        .limit(1);
      const paidRows = await db
        .select({ id: schema.expenses.id })
        .from(schema.expenses)
        .where(eq(schema.expenses.payerMemberId, args.memberId))
        .limit(1);
      if (shareRows.length > 0 || paidRows.length > 0) {
        throw new Error("This member is part of an expense, so they can't be removed.");
      }
      await db.delete(schema.members).where(eq(schema.members.id, args.memberId));
      ctx.invalidateQueries();
      return { ok: true, group_id: member.groupId };
    },
  }),

  /* ------------------------------ Expenses ------------------------------ */

  createExpense: defineAction({
    description:
      "Adds an expense with a category, split between the chosen members equally, by exact per-person amounts, or by percentages — the shares always add up to the total. The person adding the expense is always the one who paid — the payer is the active profile's own member record, derived server-side, never chosen in the form. Any group member can add an expense, and every member of the group can see it. Every non-payer share starts as a proposal that member must accept before it counts as a debt.",
    request: z.object({
      groupId: z.number().int().positive(),
      title: z.string().trim().min(1).max(100),
      amount: z.number().int().min(1).max(100000000),
      category: z.string().trim().min(1).max(30).default("Other"),
      memberIds: z.array(z.number().int().positive()).max(50).default([]),
      splitMode: z.enum(["equal", "exact", "percent"]).default("equal"),
      splitValues: z
        .array(
          z.object({
            memberId: z.number().int().positive(),
            value: z.number().int().min(0).max(100000000),
          }),
        )
        .max(50)
        .default([]),
      expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      note: z.string().trim().max(200).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const { me } = await requireMyMember(ctx, args.groupId);
      const payerMemberId = me.id;
      const db = ctx.db<typeof schema>();
      await requireCategory(ctx, args.groupId, args.category);
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, args.groupId));
      const validIds = new Set(memberRows.map((m) => m.id));
      const computed = computeShareAmounts({
        amount: args.amount,
        payerId: payerMemberId,
        mode: args.splitMode,
        memberIds: args.memberIds,
        splitValues: args.splitValues,
        validIds,
      });
      const rows = computed.filter(
        (r) => r.memberId === payerMemberId || r.amount > 0,
      );
      if (!rows.some((r) => r.memberId !== payerMemberId)) {
        throw new Error(
          args.splitMode === "equal"
            ? "Pick at least one other member to split with."
            : "Give at least one other member an amount above zero.",
        );
      }
      const result = await db
        .insert(schema.expenses)
        .values({
          groupId: args.groupId,
          title: args.title,
          amount: args.amount,
          category: args.category,
          payerMemberId,
          expenseDate: args.expenseDate,
          note: args.note,
          status: "active",
        })
        .returning({ id: schema.expenses.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Could not add the expense.");

      for (const r of rows) {
        const isPayer = r.memberId === payerMemberId;
        await db.insert(schema.expenseShares).values({
          expenseId: inserted.id,
          memberId: r.memberId,
          shareAmount: r.amount,
          acceptStatus: isPayer ? "accepted" : "pending",
          payStatus: isPayer ? "paid" : "unpaid",
        });
      }
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  acceptShare: defineAction({
    description: "You accept your own proposed share; only then does it become a debt you owe. Nobody can accept a share on someone else's behalf — in test mode you switch to that member's profile to answer theirs.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (share.memberId !== me.id) {
        throw new Error("You can only answer your own shares — switch to that member's profile to accept this one.");
      }
      if (share.acceptStatus !== "pending") throw new Error("This share was already answered.");
      await db
        .update(schema.expenseShares)
        .set({ acceptStatus: "accepted" })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  declineShare: defineAction({
    description: "You decline your own proposed share, so it never becomes a debt.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (share.memberId !== me.id) {
        throw new Error("You can only answer your own shares — switch to that member's profile to decline this one.");
      }
      if (share.acceptStatus !== "pending") throw new Error("This share was already answered.");
      await db
        .update(schema.expenseShares)
        .set({ acceptStatus: "declined" })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  escalateShareToAdmin: defineAction({
    description:
      "The person who added an expense asks the group admin to decide about a share that was declined. Only the expense's payer can raise it, only for a declined share, and only once — after that the share waits for the admin's decision.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who added this expense can ask the admin to decide about it.");
      }
      if (share.acceptStatus !== "declined") {
        throw new Error("Only a declined share can be sent to the admin.");
      }
      if (share.disputeStatus !== "none") {
        throw new Error("This share was already sent to the admin.");
      }
      await db
        .update(schema.expenseShares)
        .set({ disputeStatus: "pending" })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  decideShareDispute: defineAction({
    description:
      "The group admin decides a declined share that the expense's payer sent to them. Deciding it counts flips the share to accepted so it becomes a normal owed debt; upholding the decline leaves the share declined and it never counts. Only the group admin can decide, and only while the share is waiting for a decision.",
    request: z.object({
      shareId: z.number().int().positive(),
      countsAsOwed: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      await requireAdmin(ctx, expense.groupId);
      if (share.disputeStatus !== "pending") {
        throw new Error("This share isn't waiting for an admin decision.");
      }
      if (share.acceptStatus !== "declined") {
        throw new Error("This share is no longer declined, so there's nothing to decide.");
      }
      if (args.countsAsOwed) {
        await db
          .update(schema.expenseShares)
          .set({ acceptStatus: "accepted", disputeStatus: "decided_owed" })
          .where(eq(schema.expenseShares.id, args.shareId));
      } else {
        await db
          .update(schema.expenseShares)
          .set({ disputeStatus: "decided_declined" })
          .where(eq(schema.expenseShares.id, args.shareId));
      }
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  markPaymentSent: defineAction({
    description:
      "You mark that you sent the payment for your own share. This only sets Payment pending — the debt stays until the receiver confirms.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (share.memberId !== me.id) {
        throw new Error("You can only mark payments for your own shares.");
      }
      if (share.acceptStatus !== "accepted") throw new Error("Accept the share before paying it.");
      if (share.netBatch !== "") {
        throw new Error("This share is part of a net payment between you two — it settles from the Balances screen, not one share at a time.");
      }
      if (share.payStatus !== "unpaid") throw new Error("This payment is already on its way or done.");
      await db
        .update(schema.expenseShares)
        .set({ payStatus: "pending_confirmation" })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  confirmPayment: defineAction({
    description: "You confirm the money arrived for a share owed to you; only then is the share marked Paid and cleared. Only the member who was paid can confirm.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who was owed the money can confirm it arrived.");
      }
      if (share.netBatch !== "") {
        throw new Error("This share is part of a net payment between you two — confirm the whole net payment from the Balances screen.");
      }
      if (share.payStatus !== "pending_confirmation") {
        throw new Error("This share isn't waiting for a payment confirmation.");
      }
      await db
        .update(schema.expenseShares)
        .set({ payStatus: "paid" })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  rejectPayment: defineAction({
    description: "You say a payment owed to you did not arrive, sending the share back to unpaid. Only the member who was paid can do this.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who was owed the money can answer this payment.");
      }
      if (share.netBatch !== "") {
        throw new Error("This share is part of a net payment between you two — answer the whole net payment from the Balances screen.");
      }
      if (share.payStatus !== "pending_confirmation") {
        throw new Error("This share isn't waiting for a payment confirmation.");
      }
      await db
        .update(schema.expenseShares)
        .set({ payStatus: "unpaid", reminderSentAt: null })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  markPairPaymentSent: defineAction({
    description:
      "Settles everything you owe one member in a group in a single payment: every accepted, not-yet-sent share of yours on expenses that member paid is marked sent at once, for the combined total. All those shares move to Payment pending together until that member confirms the total once.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: pairPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof pairPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't pay yourself.");
      }
      const memberRows = await db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(eq(schema.members.groupId, args.groupId));
      if (!memberRows.some((m) => m.id === args.otherMemberId)) {
        throw new Error("That member is not in this group.");
      }
      const expRows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.groupId, args.groupId));
      let count = 0;
      let total = 0;
      for (const exp of expRows) {
        if (exp.payerMemberId !== args.otherMemberId || exp.status === "cancelled") continue;
        const shareRows = await db
          .select()
          .from(schema.expenseShares)
          .where(eq(schema.expenseShares.expenseId, exp.id));
        for (const s of shareRows) {
          if (
            s.memberId === me.id &&
            s.acceptStatus === "accepted" &&
            s.payStatus === "unpaid"
          ) {
            await db
              .update(schema.expenseShares)
              .set({ payStatus: "pending_confirmation" })
              .where(eq(schema.expenseShares.id, s.id));
            count += 1;
            total += s.shareAmount;
          }
        }
      }
      if (count === 0) {
        throw new Error("There's nothing waiting to be paid to this member.");
      }
      ctx.invalidateQueries();
      return { ok: true, group_id: args.groupId, share_count: count, total };
    },
  }),

  confirmPairPayment: defineAction({
    description:
      "Confirms one combined payment from another member: every share of theirs that is waiting for your confirmation (on expenses you paid in this group) becomes Paid at once. Only the member who was paid can confirm.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: pairPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof pairPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't confirm a payment to yourself.");
      }
      const expRows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.groupId, args.groupId));
      let count = 0;
      let total = 0;
      for (const exp of expRows) {
        if (exp.payerMemberId !== me.id || exp.status === "cancelled") continue;
        const shareRows = await db
          .select()
          .from(schema.expenseShares)
          .where(eq(schema.expenseShares.expenseId, exp.id));
        for (const s of shareRows) {
          if (
            s.memberId === args.otherMemberId &&
            s.acceptStatus === "accepted" &&
            s.payStatus === "pending_confirmation" &&
            s.netBatch === ""
          ) {
            await db
              .update(schema.expenseShares)
              .set({ payStatus: "paid" })
              .where(eq(schema.expenseShares.id, s.id));
            count += 1;
            total += s.shareAmount;
          }
        }
      }
      if (count === 0) {
        throw new Error("No payment from this member is waiting for your confirmation.");
      }
      ctx.invalidateQueries();
      return { ok: true, group_id: args.groupId, share_count: count, total };
    },
  }),

  rejectPairPayment: defineAction({
    description:
      "Says a combined payment from another member did not arrive: every share of theirs waiting for your confirmation (on expenses you paid in this group) goes back to unpaid at once. Only the member who was paid can do this.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: pairPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof pairPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't answer a payment to yourself.");
      }
      const expRows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.groupId, args.groupId));
      let count = 0;
      let total = 0;
      for (const exp of expRows) {
        if (exp.payerMemberId !== me.id || exp.status === "cancelled") continue;
        const shareRows = await db
          .select()
          .from(schema.expenseShares)
          .where(eq(schema.expenseShares.expenseId, exp.id));
        for (const s of shareRows) {
          if (
            s.memberId === args.otherMemberId &&
            s.acceptStatus === "accepted" &&
            s.payStatus === "pending_confirmation" &&
            s.netBatch === ""
          ) {
            await db
              .update(schema.expenseShares)
              .set({ payStatus: "unpaid", reminderSentAt: null })
              .where(eq(schema.expenseShares.id, s.id));
            count += 1;
            total += s.shareAmount;
          }
        }
      }
      if (count === 0) {
        throw new Error("No payment from this member is waiting for your confirmation.");
      }
      ctx.invalidateQueries();
      return { ok: true, group_id: args.groupId, share_count: count, total };
    },
  }),

  markNetPaymentSent: defineAction({
    description:
      "Settles everything between you and one member by netting: your accepted, unpaid shares owed to them and their accepted, unpaid shares owed to you are cancelled against each other, and only the difference changes hands. If you are the net debtor, every one of those shares in both directions moves to Payment pending under one net batch until the other member confirms the net amount once — then all of them become Paid together. If the two sides cancel out exactly, no payment is needed and all those shares are settled immediately. Shares still waiting for approval, declined shares, and shares already marked Payment pending are never netted in.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: netPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof netPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't settle a net payment with yourself.");
      }
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, args.groupId));
      const other = memberRows.find((m) => m.id === args.otherMemberId);
      if (!other) {
        throw new Error("That member is not in this group.");
      }
      const expRows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.groupId, args.groupId));
      type ShareRow = typeof schema.expenseShares.$inferSelect;
      const mine: ShareRow[] = [];
      const theirs: ShareRow[] = [];
      let batchPending = false;
      for (const exp of expRows) {
        if (exp.status === "cancelled") continue;
        const shareRows = await db
          .select()
          .from(schema.expenseShares)
          .where(eq(schema.expenseShares.expenseId, exp.id));
        for (const s of shareRows) {
          if (s.acceptStatus !== "accepted" || s.netBatch !== "") {
            if (s.netBatch !== "" && s.payStatus === "pending_confirmation") {
              const involvesPair =
                (s.memberId === me.id && exp.payerMemberId === args.otherMemberId) ||
                (s.memberId === args.otherMemberId && exp.payerMemberId === me.id);
              if (involvesPair) batchPending = true;
            }
            continue;
          }
          if (s.payStatus !== "unpaid") continue;
          if (s.memberId === me.id && exp.payerMemberId === args.otherMemberId) {
            mine.push(s);
          } else if (s.memberId === args.otherMemberId && exp.payerMemberId === me.id) {
            theirs.push(s);
          }
        }
      }
      if (batchPending) {
        throw new Error("A net payment between you two is already waiting for a confirmation.");
      }
      const iOwe = mine.reduce((sum, s) => sum + s.shareAmount, 0);
      const theyOwe = theirs.reduce((sum, s) => sum + s.shareAmount, 0);
      if (iOwe + theyOwe === 0) {
        throw new Error("There's nothing open between you two to settle.");
      }
      const net = iOwe - theyOwe;
      if (net < 0) {
        throw new Error(
          `After cancelling out, ${other.name} owes you the net Rs. ${-net} — they are the one who sends that payment.`,
        );
      }
      const cancelled = Math.min(iOwe, theyOwe);
      const all = [...mine, ...theirs];
      if (net === 0) {
        // The two sides cancel exactly: no money changes hands, so there is
        // no payment for anyone to confirm — settle every share at once.
        for (const s of all) {
          await db
            .update(schema.expenseShares)
            .set({ payStatus: "paid" })
            .where(eq(schema.expenseShares.id, s.id));
        }
        ctx.invalidateQueries();
        return {
          ok: true,
          group_id: args.groupId,
          share_count: all.length,
          total: 0,
          cancelled_amount: cancelled,
          settled: true,
        };
      }
      const batchId = `${me.id}:${args.otherMemberId}:${Date.now()}`;
      for (const s of all) {
        await db
          .update(schema.expenseShares)
          .set({ payStatus: "pending_confirmation", netBatch: batchId })
          .where(eq(schema.expenseShares.id, s.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: all.length,
        total: net,
        cancelled_amount: cancelled,
        settled: false,
      };
    },
  }),

  confirmNetPayment: defineAction({
    description:
      "Confirms a net payment from another member: you received the net difference, so every share in that net batch — both what they owed you and what you owed them — becomes Paid at once. Only the member who was owed the net amount can confirm.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: netPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof netPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't confirm a net payment to yourself.");
      }
      const batch = await loadNetBatch(ctx, args.groupId, me.id, args.otherMemberId);
      if (!batch) {
        throw new Error("No net payment between you two is waiting for your confirmation.");
      }
      if (batch.creditorId !== me.id) {
        throw new Error("You're the one who sent this net payment — the other member has to confirm it arrived.");
      }
      for (const s of batch.shares) {
        await db
          .update(schema.expenseShares)
          .set({ payStatus: "paid", netBatch: "" })
          .where(eq(schema.expenseShares.id, s.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: batch.shares.length,
        total: batch.net,
        cancelled_amount: batch.cancelled,
        settled: true,
      };
    },
  }),

  rejectNetPayment: defineAction({
    description:
      "Says a net payment from another member did not arrive: every share in that net batch — both directions — goes back to unpaid at once, so the full amounts are owed again. Only the member who was owed the net amount can do this.",
    request: z.object({
      groupId: z.number().int().positive(),
      otherMemberId: z.number().int().positive(),
    }),
    response: netPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof netPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.otherMemberId === me.id) {
        throw new Error("You can't answer a net payment to yourself.");
      }
      const batch = await loadNetBatch(ctx, args.groupId, me.id, args.otherMemberId);
      if (!batch) {
        throw new Error("No net payment between you two is waiting for your answer.");
      }
      if (batch.creditorId !== me.id) {
        throw new Error("You're the one who sent this net payment — only the other member can say it didn't arrive.");
      }
      for (const s of batch.shares) {
        await db
          .update(schema.expenseShares)
          .set({ payStatus: "unpaid", netBatch: "", reminderSentAt: null })
          .where(eq(schema.expenseShares.id, s.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: batch.shares.length,
        total: batch.net,
        cancelled_amount: batch.cancelled,
        settled: false,
      };
    },
  }),

  markPlanPaymentSent: defineAction({
    description:
      "Sends one payment from the Settle-up plan (Balances tab, 'Fewest payments'): you pay the plan amount directly to the member the plan names, even if your debts were to other people. Every share along the chain(s) between you and them — yours and the in-between members' — moves to Payment pending under one plan batch, until that member confirms the plan amount once and all of them become Paid together. Only shares that are accepted and not yet sent take part; if the plan has changed since it was shown, the send is refused.",
    request: z.object({
      groupId: z.number().int().positive(),
      toMemberId: z.number().int().positive(),
      amount: z.number().int().min(1).max(100000000),
    }),
    response: planPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof planPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      if (args.toMemberId === me.id) {
        throw new Error("You can't send a settle-up payment to yourself.");
      }
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, args.groupId));
      if (!memberRows.some((m) => m.id === args.toMemberId)) {
        throw new Error("That member is not in this group.");
      }
      const pool = await loadOpenSharePool(ctx, args.groupId);
      // Gross debts per ordered pair, and the shares behind each direction.
      const gross = new Map<string, number>();
      const sharesDir = new Map<string, ShareRow[]>();
      for (const { share, payerId } of pool) {
        const k = `${share.memberId}->${payerId}`;
        gross.set(k, (gross.get(k) ?? 0) + share.shareAmount);
        const arr = sharesDir.get(k) ?? [];
        arr.push(share);
        sharesDir.set(k, arr);
      }
      // Net each pair down to a single directed edge, like the Balances tab.
      const cap = new Map<string, number>();
      const seenPairs = new Set<string>();
      for (const [k, amt] of gross) {
        const [dRaw, cRaw] = k.split("->");
        const d = Number(dRaw);
        const c = Number(cRaw);
        const pairKey = `${Math.min(d, c)}:${Math.max(d, c)}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        const rev = gross.get(`${c}->${d}`) ?? 0;
        if (amt > rev) cap.set(k, amt - rev);
        else if (rev > amt) cap.set(`${c}->${d}`, rev - amt);
      }
      const { flows, total } = computeFlow(
        memberRows.map((m) => m.id),
        cap,
        me.id,
        args.toMemberId,
        args.amount,
      );
      if (total < args.amount) {
        throw new Error(
          "The plan has changed since you opened it — go back to Balances and check the updated plan.",
        );
      }
      const batch = `plan:${me.id}:${args.toMemberId}:${Date.now()}`;
      let shareCount = 0;
      for (const [k, f] of flows) {
        if (f <= 0) continue;
        const [aRaw, bRaw] = k.split("->");
        const a = Number(aRaw);
        const b = Number(bRaw);
        const forward = sharesDir.get(`${a}->${b}`) ?? [];
        const reverse = sharesDir.get(`${b}->${a}`) ?? [];
        const reverseSum = reverse.reduce((sum, s) => sum + s.shareAmount, 0);
        // The reverse shares are absorbed by the chain: they flip too.
        for (const s of reverse) {
          await db
            .update(schema.expenseShares)
            .set({ payStatus: "pending_confirmation", netBatch: batch })
            .where(eq(schema.expenseShares.id, s.id));
          shareCount += 1;
        }
        // Forward shares must cover the absorbed reverse sum plus the flow
        // itself. Whole shares flip; at most one share per edge is split so
        // the flipped total matches exactly.
        let need = reverseSum + f;
        for (const s of forward) {
          if (need <= 0) break;
          if (s.shareAmount <= need) {
            await db
              .update(schema.expenseShares)
              .set({ payStatus: "pending_confirmation", netBatch: batch })
              .where(eq(schema.expenseShares.id, s.id));
            shareCount += 1;
            need -= s.shareAmount;
          } else {
            await db
              .update(schema.expenseShares)
              .set({ shareAmount: s.shareAmount - need })
              .where(eq(schema.expenseShares.id, s.id));
            await db.insert(schema.expenseShares).values({
              expenseId: s.expenseId,
              memberId: s.memberId,
              shareAmount: need,
              acceptStatus: "accepted",
              payStatus: "pending_confirmation",
              disputeStatus: s.disputeStatus,
              netBatch: batch,
            });
            shareCount += 1;
            need = 0;
          }
        }
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: shareCount,
        total: args.amount,
        settled: false,
      };
    },
  }),

  confirmPlanPayment: defineAction({
    description:
      "Confirms a settle-up plan payment sent to you: you received the plan amount, so every share riding on that plan batch — yours, the sender's, and the in-between members' — becomes Paid at once. Only the member the plan payment was sent to can confirm it.",
    request: z.object({
      groupId: z.number().int().positive(),
      batch: z.string().trim().min(1).max(48),
    }),
    response: planPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof planPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      const found = await loadPlanBatch(ctx, args.groupId, args.batch);
      if (!found) {
        throw new Error("This settle-up payment isn't waiting for a confirmation.");
      }
      if (found.receiverId !== me.id) {
        throw new Error(
          "You're not the person this settle-up payment was sent to — only they can confirm it arrived.",
        );
      }
      for (const s of found.shares) {
        await db
          .update(schema.expenseShares)
          .set({ payStatus: "paid", netBatch: "" })
          .where(eq(schema.expenseShares.id, s.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: found.shares.length,
        total: found.total,
        settled: true,
      };
    },
  }),

  rejectPlanPayment: defineAction({
    description:
      "Says a settle-up plan payment sent to you did not arrive: every share riding on that plan batch goes back to unpaid at once, so the full amounts are owed again and the plan can be worked out fresh. Only the member the plan payment was sent to can do this.",
    request: z.object({
      groupId: z.number().int().positive(),
      batch: z.string().trim().min(1).max(48),
    }),
    response: planPaymentResponse,
    async handler(ctx, args): Promise<z.infer<typeof planPaymentResponse>> {
      const db = ctx.db<typeof schema>();
      const { me } = await requireMyMember(ctx, args.groupId);
      const found = await loadPlanBatch(ctx, args.groupId, args.batch);
      if (!found) {
        throw new Error("This settle-up payment isn't waiting for your answer.");
      }
      if (found.receiverId !== me.id) {
        throw new Error(
          "You're not the person this settle-up payment was sent to — only they can say it didn't arrive.",
        );
      }
      for (const s of found.shares) {
        await db
          .update(schema.expenseShares)
          .set({ payStatus: "unpaid", netBatch: "", reminderSentAt: null })
          .where(eq(schema.expenseShares.id, s.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        group_id: args.groupId,
        share_count: found.shares.length,
        total: found.total,
        settled: false,
      };
    },
  }),

  addCategory: defineAction({
    description:
      "Adds a custom expense category to a group, on top of the built-ins (Food, Petrol, Hotel, Tickets, Other). Any member of the group can add one; every member can then use it on expenses.",
    request: z.object({
      groupId: z.number().int().positive(),
      name: z.string().trim().min(1).max(30),
    }),
    response: z.object({
      ok: z.literal(true),
      group_id: z.number(),
      category: z.string(),
    }),
    async handler(ctx, args) {
      await requireMyMember(ctx, args.groupId);
      if (BUILTIN_CATEGORIES.some((c) => c.toLowerCase() === args.name.toLowerCase())) {
        throw new Error("That category already exists.");
      }
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.categories)
        .where(eq(schema.categories.groupId, args.groupId));
      if (rows.some((r) => r.name.toLowerCase() === args.name.toLowerCase())) {
        throw new Error("That category already exists in this group.");
      }
      await db.insert(schema.categories).values({ groupId: args.groupId, name: args.name });
      ctx.invalidateQueries();
      return { ok: true as const, group_id: args.groupId, category: args.name };
    },
  }),

  setExpenseReceipt: defineAction({
    description:
      "Attaches a photo of the bill/receipt to an expense (or replaces the existing one). Only the person who added the expense can do this. The photo is stored as an owned blob; the expense keeps only its key.",
    request: z.object({
      expenseId: z.number().int().positive(),
      dataBase64: z.string().min(1).max(10000000),
      mimeType: z.string().min(1).max(60),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who added this expense can attach its receipt.");
      }
      if (!["image/jpeg", "image/png", "image/webp"].includes(args.mimeType)) {
        throw new Error("The receipt has to be a JPEG, PNG, or WebP photo.");
      }
      const key = `receipts/${expense.id}`;
      await ctx.blobs.put(key, base64ToBytes(args.dataBase64), {
        contentType: args.mimeType,
      });
      await db
        .update(schema.expenses)
        .set({ receiptBlobKey: key })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  removeExpenseReceipt: defineAction({
    description:
      "Removes the receipt photo from an expense. Only the person who added the expense can do this.",
    request: z.object({ expenseId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who added this expense can remove its receipt.");
      }
      await db
        .update(schema.expenses)
        .set({ receiptBlobKey: "" })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  sendReminder: defineAction({
    description:
      "Sends one gentle in-app reminder about an accepted, still-unpaid share, from the person who is owed the money (the expense's payer) to the member who owes it. One reminder per share until it is paid — while a reminder is standing, no second one can be sent. The reminder is recorded on the share and shown in the app; there is no push notification behind it yet.",
    request: z.object({ shareId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const { share, expense } = await getShareAndExpense(ctx, args.shareId);
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who is owed this money can send a reminder.");
      }
      if (share.memberId === expense.payerMemberId) {
        throw new Error("That's your own share of the expense.");
      }
      if (share.acceptStatus !== "accepted") {
        throw new Error("You can only remind about a share the member has accepted.");
      }
      if (share.payStatus !== "unpaid") {
        throw new Error("This share isn't waiting for a payment.");
      }
      if (share.reminderSentAt) {
        throw new Error("A reminder was already sent for this share — one is enough until it's paid.");
      }
      await db
        .update(schema.expenseShares)
        .set({ reminderSentAt: new Date() })
        .where(eq(schema.expenseShares.id, args.shareId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  updateExpense: defineAction({
    description:
      "Edits an expense: title, amount, date, category, note, and the split (equal, exact amounts, or percentages). Only the person who added the expense — always its payer — can edit it, and only while it is active. A share that is already Paid, or whose payment is on its way, is never changed: if the edit would change such a share's amount or drop its member, the edit is refused. An accepted share whose amount changes goes back to a proposal the member must accept again; an amount that stays the same keeps its acceptance.",
    request: z.object({
      expenseId: z.number().int().positive(),
      title: z.string().trim().min(1).max(100),
      amount: z.number().int().min(1).max(100000000),
      category: z.string().trim().min(1).max(30).default("Other"),
      expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      note: z.string().trim().max(200).default(""),
      splitMode: z.enum(["equal", "exact", "percent"]).default("equal"),
      memberIds: z.array(z.number().int().positive()).max(50).default([]),
      splitValues: z
        .array(
          z.object({
            memberId: z.number().int().positive(),
            value: z.number().int().min(0).max(100000000),
          }),
        )
        .max(50)
        .default([]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.payerMemberId !== me.id) {
        throw new Error("Only the person who added this expense can edit it.");
      }
      if (expense.status !== "active") {
        throw new Error("A cancelled expense, or one being cancelled, can't be edited.");
      }
      await requireCategory(ctx, expense.groupId, args.category);
      const memberRows = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.groupId, expense.groupId));
      const validIds = new Set(memberRows.map((m) => m.id));
      const nameOf = (id: number) =>
        memberRows.find((m) => m.id === id)?.name ?? "A member";
      const computed = computeShareAmounts({
        amount: args.amount,
        payerId: expense.payerMemberId,
        mode: args.splitMode,
        memberIds: args.memberIds,
        splitValues: args.splitValues,
        validIds,
      });
      const newAmountByMember = new Map(
        computed
          .filter((r) => r.memberId === expense.payerMemberId || r.amount > 0)
          .map((r) => [r.memberId, r.amount]),
      );
      if (![...newAmountByMember.keys()].some((id) => id !== expense.payerMemberId)) {
        throw new Error("Pick at least one other member to split with.");
      }
      const shareRows = await db
        .select()
        .from(schema.expenseShares)
        .where(eq(schema.expenseShares.expenseId, args.expenseId));
      // Paid shares — and shares whose payment is already on its way — are
      // locked: their amount and membership cannot change.
      for (const s of shareRows) {
        if (s.memberId === expense.payerMemberId) continue;
        const locked = s.payStatus !== "unpaid" || s.netBatch !== "";
        if (!locked) continue;
        const next = newAmountByMember.get(s.memberId);
        if (next == null || next !== s.shareAmount) {
          throw new Error(
            s.payStatus === "paid"
              ? `${nameOf(s.memberId)}'s share is already Paid, so that part of the expense can't be changed.`
              : `A payment involving ${nameOf(s.memberId)}'s share is already on its way, so that part can't be changed until it is confirmed or rejected.`,
          );
        }
      }
      const existingIds = new Set(shareRows.map((s) => s.memberId));
      for (const s of shareRows) {
        const next = newAmountByMember.get(s.memberId);
        if (s.memberId === expense.payerMemberId) {
          if (next != null && next !== s.shareAmount) {
            await db
              .update(schema.expenseShares)
              .set({ shareAmount: next })
              .where(eq(schema.expenseShares.id, s.id));
          }
          continue;
        }
        if (next == null) {
          await db.delete(schema.expenseShares).where(eq(schema.expenseShares.id, s.id));
          continue;
        }
        if (next !== s.shareAmount) {
          // A changed amount re-opens the share: it becomes a proposal the
          // member must accept again, any admin dispute is dropped, and a
          // standing reminder no longer applies to the new amount.
          await db
            .update(schema.expenseShares)
            .set({
              shareAmount: next,
              acceptStatus: "pending",
              disputeStatus: "none",
              reminderSentAt: null,
            })
            .where(eq(schema.expenseShares.id, s.id));
        }
      }
      for (const [memberId, amount] of newAmountByMember) {
        if (memberId === expense.payerMemberId || existingIds.has(memberId)) continue;
        await db.insert(schema.expenseShares).values({
          expenseId: args.expenseId,
          memberId,
          shareAmount: amount,
          acceptStatus: "pending",
          payStatus: "unpaid",
        });
      }
      await db
        .update(schema.expenses)
        .set({
          title: args.title,
          amount: args.amount,
          category: args.category,
          expenseDate: args.expenseDate,
          note: args.note,
        })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  requestCancel: defineAction({
    description:
      "You ask to cancel an expense you are involved in. It stays active until another involved member agrees.",
    request: z.object({ expenseId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.status === "cancelled") throw new Error("This expense is already cancelled.");
      if (expense.status === "cancel_requested") {
        throw new Error("A cancel request is already waiting for the other side to agree.");
      }
      const shareRows = await db
        .select()
        .from(schema.expenseShares)
        .where(eq(schema.expenseShares.expenseId, args.expenseId));
      const isInvolved =
        expense.payerMemberId === me.id ||
        shareRows.some((s) => s.memberId === me.id);
      if (!isInvolved) throw new Error("Only someone involved in this expense can ask to cancel it.");
      await db
        .update(schema.expenses)
        .set({ status: "cancel_requested", cancelRequestedBy: me.id })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  confirmCancel: defineAction({
    description:
      "You agree to a cancel request on an expense you are involved in, which cancels the expense for everyone. The member who asked cannot confirm their own request.",
    request: z.object({ expenseId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.status !== "cancel_requested") throw new Error("No cancel request is waiting.");
      if (expense.cancelRequestedBy === me.id) {
        throw new Error("The other side has to agree — you can't confirm your own cancel request.");
      }
      const shareRows = await db
        .select()
        .from(schema.expenseShares)
        .where(eq(schema.expenseShares.expenseId, args.expenseId));
      const isInvolved =
        expense.payerMemberId === me.id ||
        shareRows.some((s) => s.memberId === me.id);
      if (!isInvolved) throw new Error("Only someone involved in this expense can agree to cancel it.");
      await db
        .update(schema.expenses)
        .set({ status: "cancelled" })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),

  rejectCancel: defineAction({
    description: "You reject a cancel request on an expense you are involved in, so the expense stays active.",
    request: z.object({ expenseId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.id, args.expenseId))
        .limit(1);
      const expense = rows[0];
      if (!expense) throw new Error("That expense no longer exists.");
      const { me } = await requireMyMember(ctx, expense.groupId);
      if (expense.status !== "cancel_requested") throw new Error("No cancel request is waiting.");
      if (expense.cancelRequestedBy === me.id) {
        throw new Error("You made this request — another member has to answer it.");
      }
      await db
        .update(schema.expenses)
        .set({ status: "active", cancelRequestedBy: null })
        .where(eq(schema.expenses.id, args.expenseId));
      ctx.invalidateQueries();
      return { ok: true, group_id: expense.groupId };
    },
  }),
} satisfies ActionsModule;
