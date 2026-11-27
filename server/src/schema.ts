import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  displayName: text("display_name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Test-mode profiles (email login removed 2026-11-27 at the user's request so
 * the app can be tested with fake accounts). A profile is just a name plus a
 * unique key (e.g. "uzair", "ahmed"); there is no password or verification.
 * Members and join requests link to a profile through `profile_key`, and the
 * currently active profile is stored as a single row in `sessions`.
 */
export const profiles = sqliteTable("profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull(),
  name: text("name").notNull(),
  /**
   * Verified Google email for profiles created by real "Sign in with
   * Google" (added 2026-11-27). "" for local test profiles. `googleSub` is
   * the Google account's stable subject id from the verified ID token; ""
   * for test profiles. A profile with a googleSub can only become active
   * through a freshly verified Google ID token — never through the test
   * profile picker.
   */
  email: text("email").notNull().default(""),
  googleSub: text("google_sub").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey(),
  profileKey: text("profile_key").notNull().default(""),
});

export const groups = sqliteTable("groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  context: text("context").notNull().default(""),
  joinCode: text("join_code").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const members = sqliteTable("members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => groups.id),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  profileKey: text("profile_key").notNull().default(""),
  role: text("role", { enum: ["admin", "member"] })
    .notNull()
    .default("member"),
  easypaisaName: text("easypaisa_name").notNull().default(""),
  easypaisaNumber: text("easypaisa_number").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const joinRequests = sqliteTable("join_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => groups.id),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  profileKey: text("profile_key").notNull().default(""),
  status: text("status", { enum: ["pending", "approved", "rejected"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Custom expense categories a group added on top of the built-ins
 * (Food, Petrol, Hotel, Tickets, Other). Built-ins are not stored here.
 */
export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => groups.id),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const expenses = sqliteTable("expenses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => groups.id),
  title: text("title").notNull(),
  amount: integer("amount").notNull(),
  /** Category name: a built-in (Food, Petrol, Hotel, Tickets, Other) or one
   * of the group's custom categories. */
  category: text("category").notNull().default("Other"),
  /** Owned blob key of the receipt/bill photo, "" when none was attached.
   * The photo bytes live in ctx.blobs, never in the database. */
  receiptBlobKey: text("receipt_blob_key").notNull().default(""),
  payerMemberId: integer("payer_member_id")
    .notNull()
    .references(() => members.id),
  expenseDate: text("expense_date").notNull(),
  note: text("note").notNull().default(""),
  status: text("status", { enum: ["active", "cancel_requested", "cancelled"] })
    .notNull()
    .default("active"),
  cancelRequestedBy: integer("cancel_requested_by"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const expenseShares = sqliteTable("expense_shares", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  expenseId: integer("expense_id")
    .notNull()
    .references(() => expenses.id),
  memberId: integer("member_id")
    .notNull()
    .references(() => members.id),
  shareAmount: integer("share_amount").notNull(),
  acceptStatus: text("accept_status", {
    enum: ["pending", "accepted", "declined"],
  })
    .notNull()
    .default("pending"),
  payStatus: text("pay_status", {
    enum: ["unpaid", "pending_confirmation", "paid"],
  })
    .notNull()
    .default("unpaid"),
  /**
   * Admin escalation for a declined share (added 2026-11-27): when a member
   * declines a share, the person who added the expense can ask the group
   * admin to decide. "pending" = waiting for the admin; "decided_owed" = the
   * admin ruled the share counts (accept_status is flipped to "accepted");
   * "decided_declined" = the admin upheld the decline. "none" = never raised.
   */
  disputeStatus: text("dispute_status", {
    enum: ["none", "pending", "decided_owed", "decided_declined"],
  })
    .notNull()
    .default("none"),
  /**
   * Net-settlement batch marker (added 2026-11-27): when two members owe
   * each other, the net debtor can settle both sides with one payment of the
   * difference. Every share flipped to "pending_confirmation" by that one
   * action carries the same batch id, "{debtorMemberId}:{creditorMemberId}:{ts}",
   * so the net creditor can confirm (or reject) the whole batch at once and
   * per-share / per-direction actions leave batched shares alone. "" = the
   * share is not part of a net settlement.
   *
   * Settle-up plan payments (added 2026-11-27) use the same column with a
   * "plan:" prefix: "plan:{payerMemberId}:{receiverMemberId}:{ts}". A plan
   * payment can reroute debts through other members, so its batch can span
   * shares from several pairs; the prefix keeps plan batches and pair
   * batches apart — each flow only ever answers its own kind.
   */
  netBatch: text("net_batch").notNull().default(""),
  /**
   * When the person owed this share last sent the debtor a gentle reminder
   * (added 2026-11-27). One reminder per share until it is paid: while this
   * is set, no second reminder can be sent; it is cleared when a rejected
   * payment sends the share back to unpaid, or when an edit changes the
   * share's amount and re-opens it for approval. Null = never reminded.
   */
  reminderSentAt: integer("reminder_sent_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
