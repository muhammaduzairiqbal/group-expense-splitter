# Group Expense Splitter

Split group expenses with friends — hotel dinners, university, trips, anywhere.
An expense is only a proposal until every involved person accepts it, a payment
stays **Payment pending** until the receiver confirms it, and cancelling an
expense needs both sides to agree.

## Features

- **Groups** — create a group, share a 6-character invite code, approve join requests (admin only). Groups are visible only to their members.
- **Expenses** — equal split, or unequal split by exact amounts or percentages. The person who adds an expense is always the payer. Receipt photo (payer only), categories (Food, Petrol, Hotel, Tickets, Other + custom), search, monthly summary with Copy / Download (.txt), edit an expense (changed shares re-open for approval; a Paid share can never be changed).
- **Proposal until accepted** — a share never becomes a debt until the member accepts it. A declined share can be sent to the group admin, whose decision is final.
- **Payments** — mark sent → Payment pending → receiver confirms → Paid. Pay shows the receiver's Easypaisa number + QR code (Copy button).
- **Pair-wise netting** — two-way debts cancel automatically; only the difference is owed. Paying the net settles both sides at once. Settle-up plan in Balances: **Fewest payments** or **Pay who you owe directly** (defaults to fewest).
- **Balances** — who owes whom, balance per person, waiting-for-approval; combined per-person total lives only in Balances (tap a person for the per-expense breakdown and to settle the whole total in one payment).
- **Reminders** — one gentle in-app reminder per unpaid share.
- **Real Google sign-in** — Google Identity Services (FedCM first, popup fallback). The ID token is verified server-side with Google. Google accounts link to members by email. Local test profiles still work for testing and can never impersonate a Google account.
- **Never a blank page** — a profile with no groups sees "No groups yet" with Create / Join / Switch profile actions.

## Tech

- Frontend: React 19 + TypeScript + Tailwind CSS (`client/`)
- Backend: Bun + TypeScript server actions + SQLite via Drizzle ORM (`server/`, `drizzle/` — migrations `0001`–`0009`)
- The app runs on Muse's hosted TypeScript runtime (`@hatch/space-sdk`): the
  client POSTs `{action, args}` to `./actions`, and the server keeps state in
  a local SQLite database (`app.db`, not in this repo).

## Run locally (on the Muse VM / any machine with Bun)

```bash
bun install
bun run build:server   # bundles server/src/actions.ts -> server/dist/actions.js
```

The client bundle (`bun run build:client`) is produced by the Muse artifact
runtime only — `@hatch/space-sdk/build` refuses to run by hand outside it.
The runtime then serves `client/dist/index.html` and the `./actions` endpoint
backed by SQLite. This is a Muse "space" app — see `space.json`.

Known notes on a fresh checkout:
- `bun run typecheck` currently reports 3 pre-existing `TS4114` errors in
  `client/src/App.tsx` (`AppErrorBoundary` members missing the `override`
  modifier). They are present in the live app as-is; the runtime build does
  not block on them. Fix: add `override` to `state`, `componentDidCatch`,
  and `render` in that class.
- `bun install` needs the `@hatch/space-sdk` file dependency
  (`file:/opt/hatch/skills/spaces/ts-runtime/dist/space-sdk.tgz`), which only
  exists on a Muse VM.

## Google sign-in setup

- Google Cloud project: **Group Expense Splitter** (`group-expense-splitter-516018`)
- OAuth client: Web application **Group Expense Splitter Web**
- Client ID: `564274268427-p5va0tljap8bti82tmlfgp1fquei7iec.apps.googleusercontent.com`
  (a public identifier, not a secret — no client secret is used anywhere)
- Authorized JavaScript origin: `https://muse.ai`
- Consent screen: External / Testing, scopes `openid`, `email`, `profile`.
  While it stays in Testing, only test users added in Google Cloud can sign in
  with Google. To let anyone sign in, publish the consent screen and add the
  new site's origin to the client's Authorized JavaScript origins.

The Client ID is referenced in `client/src/App.tsx` and `server/src/actions.ts`.

## Deploying elsewhere (e.g. Netlify)

The full app **cannot run as-is on Netlify**: the backend is Bun + SQLite
server actions served by the Muse runtime, and there is no Netlify Functions /
server adapter in this repo. A static deploy of the built client
(`bun run build:client` → `client/dist/`) will show the real UI (sign-in
screen, Google button), but every data action will fail because there is no
`./actions` backend and no database. To run it fully elsewhere you need a
host that runs Bun, serves `./actions`, and provides SQLite (or a Postgres
adapter for Drizzle) — that adapter is not part of this export.

## Rules (the short version)

1. A share is a proposal until accepted — nobody can put a debt on someone else.
2. A payment is only Paid when the receiver confirms it.
3. Cancelling needs both sides. A declined share can be appealed to the admin.
4. Only accepted, unpaid shares are netted. Waiting-for-approval and declined
   shares never count toward a balance.
5. A Paid share can never be edited.
