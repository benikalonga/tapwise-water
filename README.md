# Tapwise

**Mobile-first, offline-first PWA for water utilities.** Meter readers walk their book with no
network, cashiers receipt payments at the counter or in the field, standpipe kiosk operators close
their day, and supervisors run service requests and the zone water balance. Everything is recorded
on the phone first and synced when coverage returns.

Tapwise covers the same ground as a utility billing system (customers, meters, bills, payments,
field work, losses), but organised around the **jobs people do in the field each day**.

## Features

### Meter walk book (`METER_READER`)
* Accounts listed in **walk order** per book, with a progress bar for the month and "next stop".
* Big digit-by-digit register entry sized to the meter's dial (4, 5 or 6 digits).
* **Rollover detection**: a register that wrapped past its last digit (e.g. `9990 → 0005` on a
  4-digit dial) is billed as 15 m³, not rejected. A lower reading that is not a rollover is refused.
* **Usage checks** against the account's rolling average: zero use, low use and high use. High use
  must be re-read and confirmed on the device, and the server refuses it otherwise.
* **No access, damaged meter, meter running backwards** produce an *estimated* bill at the
  average. Damaged and backwards meters automatically open a **meter change** request.
* Live bill preview while typing, from the cached tariff.

### Billing (server side, on sync)
* **Increasing-block tariffs** per customer class (domestic, commercial, institution, kiosk), with a
  low-priced **lifeline block** first, a fixed service charge, a **sewer surcharge** for connected
  accounts and VAT. Band layouts are validated (no gaps, open-ended last band).
* The bill is issued in the same transaction as the reading, and any account **credit is applied
  automatically**.
* Estimated bills do not move the register or the average.

### Receipting (`CASHIER`)
* Cash, mobile money or bank deposit, with a reference code (never a phone number).
* **Oldest bill first** allocation, previewed before saving. Anything left over becomes credit.
* Day-end list of today's receipts with the total.

### Standpipe kiosks (`KIOSK_OPERATOR`)
* Daily close: bulk meter opening/closing, containers sold by size (20 L, 10 L, 5 L), cash handed in.
* Litres dispensed vs litres sold gives the **kiosk loss %**, with an alert above 10 %.
* Cash expected vs cash declared: **balanced, short or over**.
* The opening meter must equal yesterday's closing meter; two devices closing the same kiosk get a
  conflict instead of a silent overwrite.

### Service requests (`SUPERVISOR`)
| Type | Steps |
| --- | --- |
| New connection | submitted → surveyed → quoted → fee paid → installed → closed |
| Disconnection | submitted → scheduled → disconnected → closed |
| Reconnection | submitted → cleared → reconnected → closed (cannot be *cleared* while arrears remain) |
| Meter change | submitted → scheduled → replaced → closed |

Each step records who moved it and when. Moving a step that another device already moved returns a
conflict. Disconnecting and reconnecting change the account status.

### Reports (online)
* **Water balance**: bulk production entered by the supervisor vs billed and kiosk volume →
  **non-revenue water %**, with the share of estimated volume.
* **Disconnection list**: accounts with arrears above a threshold whose oldest unpaid bill is older
  than the grace period.
* **Collections** by channel and cashier for a given day.

## Domain commands

| Command | Rules enforced server-side |
| --- | --- |
| `reading.capture` | one reading per account and period, period after the last one, rollover vs negative, confirmed high use, bill issued with credit applied, meter change request on faulty meters |
| `payment.receipt` | positive amount, oldest bill first, remainder to credit |
| `kiosk.closeDay` | opening = last closing (else conflict), closing ≥ opening, litres and cash reconciliation, one close per kiosk and day |
| `request.open` | account required except for new connections, no duplicate open request, status pre-checks |
| `request.advance` | optimistic `from` status, arrears guard on reconnection, account status updates |
| `zone.recordProduction` | supervisor only, one figure per zone and month |

## Data model (MariaDB)

`zones` → `accounts` (walk book, class, dial digits, register, average, credit, status) →
`readings` and `bills` (one per account and period, itemised lines as JSON) → `payments`
(allocations as JSON). `tariffs` (bands as JSON), `kiosks` → `kiosk_days`, `service_requests`
(history as JSON), `zone_production`. `CHECK` constraints keep credit non-negative and
`paid ≤ total`.

## Sync scope

`X-Sync-Scope` = one or more **zone codes** (e.g. `ZONE_A`). Tariffs are global. Roles:
`METER_READER`, `CASHIER`, `KIOSK_OPERATOR`, `SUPERVISOR`.

## Tech stack

| Layer | Choice |
| --- | --- |
| Language | TypeScript (strict) end to end |
| Web client | React 18, React Router, Vite, `vite-plugin-pwa` (Workbox). **Mobile-first**: wave header, floating pill dock, 44 px touch targets, safe-area insets, installable |
| Offline store | IndexedDB via Dexie (`dexie-react-hooks` live queries) |
| API | Node.js 20+, Express, Zod validation |
| Database | MariaDB 10.6+ (InnoDB, utf8mb4) via the official `mariadb` connector |
| Tests | Vitest (pure domain logic in `packages/shared`) |
| Tooling | npm workspaces, `tsx` for dev, `tsup` for server builds. **No Docker required.** |

## Offline-first sync model

```
 ┌──────────── Browser / PWA ─────────────┐          ┌──────────── API (Express) ────────────┐
 │ React UI ──reads──▶ IndexedDB (Dexie)  │          │ POST /api/sync/push                    │
 │    │                     ▲             │  push    │   for each command (in order):         │
 │    └─ command ─▶ outbox ─┼─────────────┼────────▶ │   • idempotency check (mutationId)     │
 │       (+ optimistic row) │             │          │   • Zod validation + domain rules      │
 │                          │  pull       │          │   • write rows in ONE transaction      │
 │       change log ────────┴─────────────┼◀──────── │   • append snapshots to change log     │
 └────────────────────────────────────────┘          │ GET /api/sync/pull?since=<seq>         │
                                                     └──────────────── MariaDB ───────────────┘
```

* **Commands, not row diffs.** The device queues intent (`entity.op` + payload). The server
  re-validates every command against current state, so rules hold even after days offline.
* **Exactly-once.** Each command has a client UUID; replays return the stored result.
* **Optimistic UI.** Screens write a provisional row flagged `_pending` in the same Dexie
  transaction as the outbox entry; the server snapshot replaces it.
* **Visible rejections.** Rejected or conflicting commands appear on the **Sync** screen to retry
  or discard (discarding removes the optimistic row).
* **Partitioned pull** by zone, and a **resilient loop**: on start, on `online`, on tab focus,
  every 15 s, with exponential backoff up to 5 min. The service worker never caches `/api`.

## Getting started (no Docker)

Prerequisites: **Node.js ≥ 20.11** and a local or remote **MariaDB ≥ 10.6**.

```bash
npm install
cp apps/server/.env.example apps/server/.env   # replace every CAPITALISED placeholder
npm run db:migrate                              # creates the database if needed
npm run db:seed                                 # placeholder zone, books, 24 accounts, 1 kiosk
npm run dev                                     # API :4000 + PWA :5173
```

Open the app, go to **Device**, and keep the defaults (`ZONE_A`, all roles) to try every screen.

| Command | What it does |
| --- | --- |
| `npm run dev` | API with hot reload + Vite dev server with `/api` proxy |
| `npm run build` | Bundles the API to `apps/server/dist` and the PWA to `apps/web/dist` |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Vitest unit tests for tariffs, rollover, receipting, kiosk close, requests |
| `npm run db:migrate` | Applies `apps/server/migrations/*.sql` in order (checksummed) |
| `npm run db:seed` | Inserts placeholder reference data and publishes it to the change log |

Production: `npm run build`, run `node apps/server/dist/index.js` behind your reverse proxy, and
serve `apps/web/dist` as static files with `/api` proxied to Node.

## Identity & privacy

This repository contains **no passwords, API keys, tokens or personal data**.

* The API expects an **identity-aware gateway** (OIDC proxy, mTLS…) to inject `X-Actor-Id`,
  `X-Actor-Roles` and `X-Sync-Scope` from verified claims. The *Device* screen sets them for local
  development only.
* Customers are account codes (`ACC_0001`), sites are plot codes (`PLOT_REF`), staff are operator
  codes (`READER_001`). There are no name, address or phone fields anywhere, and reference fields
  only accept upper-case codes. Organisation details are placeholders (`ORG_NAME`, `ORG_CONTACT`).
* Configuration lives in `apps/server/.env` (git-ignored); `.env.example` holds placeholders only.
* Helmet headers, strict CORS allow-list, 1 MB body limit, parameterised SQL, and an append-only
  command log (`sync_mutations`) that doubles as an audit trail.

## Repository layout

```
.
├── apps/
│   ├── server/            # Express API: migrations, domain commands, reports, sync engine
│   └── web/               # React PWA: Dexie mirror + outbox, sync manager, screens
├── packages/shared/       # Zod schemas + pure domain logic used by both sides (unit-tested)
├── .github/workflows/     # CI: typecheck, test, build
└── LICENSE                # MIT
```

## License

[MIT](./LICENSE) © 2026 benikalonga. Free to use, copy, modify, merge, publish, distribute,
sublicense and sell, for any purpose, provided the copyright and licence notice are kept.
