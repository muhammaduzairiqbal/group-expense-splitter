DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  context TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  name TEXT NOT NULL,
  easypaisa_name TEXT NOT NULL DEFAULT '',
  easypaisa_number TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  title TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payer_member_id INTEGER NOT NULL REFERENCES members(id),
  expense_date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  cancel_requested_by INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE expense_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id INTEGER NOT NULL REFERENCES expenses(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  share_amount INTEGER NOT NULL,
  accept_status TEXT NOT NULL DEFAULT 'pending',
  pay_status TEXT NOT NULL DEFAULT 'unpaid',
  created_at INTEGER NOT NULL
);
