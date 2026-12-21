> **Status note (2026-12-21):** This is the original architecture research report, kept for reference. The optional Supabase cloud relay described in Section 4 was removed from the code in PR #23 (`refactor(sync): remove cloud sync and Supabase support`). Pita now syncs only locally or directly with the desktop app over LAN or Tailscale. See [remaining_work_plan.md](remaining_work_plan.md) for open work.

# Offline-First Mobile and Desktop Budget Tracker: Architecture and Implementation Plan  
This architectural and implementation plan defines a production-oriented, offline-first personal budget tracker targeting mobile (**React Native / Expo SDK 58**) and desktop (**Tauri v2 / Rust**), built around a shared, conflict-safe **SQLite** schema using Hybrid Logical Clock (HLC) delta synchronization, field-level Last-Write-Wins (LWW) merging, and SHA-256 content-addressed media storage. As of **December 2026**, the recommended data layer combines **expo-sqlite \+ drizzle-orm@0.45.4** on mobile with **rusqlite** on desktop, choosing against WatermelonDB due to documented React Native New Architecture and peer-dependency friction in its issue tracker and avoiding raw database file syncing in favor of logical delta replication over a **Tailscale P2P-first** link—with an **optional, user-connected (Bring-Your-Own-Cloud) online database relay** such as the user's own **Supabase** project.  
To prevent silent startup failures and security regressions, the architecture upgrades off the query's 58.0.7 patch target to the latest SDK 58 patch release (58.0.26 or newer) to pick up subsequent runtime fixes. It also embeds explicit Android **R8/ProGuard -keep rules** to neutralize a known expo-background-task release crash, asserts **PRAGMA cipher_version** before setting SQLCipher keys so unencrypted fallback builds fail loudly, and avoids opening raw synced SQLite -wal files on desktop because of **RUSTSEC-2026-0459 / CVE-2026-119375** affecting bundled-sqlcipher builds linked against SQLite versions earlier than 3.54.0.  
All financial figures are stored as integer minor units (e.g., centavos or cents) inside an encrypted local SQLite database that serves as the single source of truth on every device. Zero bank APIs are used: users manually maintain banks and e-banks with user-entered balances, reconciliation adjustments, custom or official logos (URL or local image), itemized receipt records, budgets, and recurring bills. By default, the app operates **100% local-only** or syncs directly over the user's OS Tailscale tailnet to an embedded **Axum 0.8.9** listener inside the Tauri desktop app, with zero developer-hosted cloud infrastructure required. If a user wants an always-on online database, they can optionally connect their own **Supabase** project (or future compatible relay) directly inside the app's settings.

## **1. Technology Stack Selection and Version Baseline**

All package versions below reflect the stable ecosystem state as of December 2026. Because **Expo SDK 59 Beta** launched on December 16, 2026, SDK 58 (released October 15, 2026, built for iOS 27 and React Native 0.88) remains the appropriate production baseline.

| Layer | Mobile (Expo / React Native) | Desktop (Tauri v2 / Rust) | Version Baseline & Key Notes (Dec 2026) |
| :---- | :---- | :---- | :---- |
| **App Framework** | Expo SDK 58 (React Native 0.88) | Tauri 2.13.1 (wry 0.58.2, tao 0.38.0) | Target latest expo@58.0.x patch (e.g., 58.0.26) rather than 58.0.7; SDK 58 EAS iOS aliases point to Xcode 27.1. |
| **Routing / UI Shell** | Expo Router 58 | React \+ Vite (Tauri WebView) | Expo Router 58 makes data loaders, server rendering, middleware, native tabs, and toolbars stable; introduces breaking navigation defaults. |
| **Styling** | NativeWind 4.2.7 (recommended) or 5.0.0-rc.2 | Tailwind CSS (v3.4 or v4.1) | Stay on NativeWind 4.2.7 for stability; adopt 5.0.0-rc.2 only after RN 0.88 smoke testing. |
| **Icons** | lucide-react-native@1.94.0 | lucide-react | Tree-shakable via react-native-svg; avoid import * as icons from 'lucide-react-native/icons' to prevent bundle bloat. |
| **Local SQL Database** | expo-sqlite \+ SQLCipher (useSQLCipher: true) | rusqlite (bundled-sqlcipher) | Avoid tauri-plugin-sql for desktop encryption because it lacks clean SQLCipher integration. |
| **ORM / Query Layer** | drizzle-orm@0.45.4 \+ drizzle-kit | Raw typed SQL / rusqlite repository layer | Drizzle 0.45.4 (~7.4 kB min+gzip per Drizzle docs; ~8.2 kB via Bundlephobia) is stable; avoid 1.0.0-rc.6 in production. |
| **Fast KV Storage** | react-native-mmkv v4 (NitroModules) | tauri-plugin-store@2.5.1 | MMKV v4 uses JSI/C++ (~30x faster than AsyncStorage in react-native-mmkv's own benchmark suite) with optional AES-256 encryption. |
| **Secrets / Keystore** | expo-secure-store (requireConfirmation on Android) | tauri-plugin-stronghold@2.4.0 / OS keyring | Stores SQLCipher master key, device pairing secret, and optional user-supplied cloud relay credentials/session tokens. |
| **Client State** | Zustand | Zustand | Ephemeral UI state, filters, and active sync status only; never duplicate full SQLite tables in memory. |
| **Forms & Validation** | React Hook Form v8 \+ Zod 4.6.7 | React Hook Form v8 \+ Zod 4.6.7 | Use @hookform/resolvers v4+ (supports Zod 4 per community migration reports) shared from packages/validation. |
| **Media & Scanning** | expo-camera, expo-image-manipulator, expo-file-system, expo-image | tauri-plugin-dialog@2.9.0, tauri-plugin-fs@2.8.0, sha2 crate | Uses SDK 58's CameraView.scanDocumentAsync, File.digest(), and SaveFormat.WEBP. |
| **Background & Alerts** | expo-background-task, expo-notifications | tokio background worker \+ tauri-plugin-notification@2.8.1 | expo-background-fetch is deprecated; add Android R8 rules for expo-background-task. |
| **P2P Sync Server** | HTTP Client (fetch) over OS Tailscale VPN | axum@0.8.9 \+ tokio \+ tower-http | Bind Axum to the Tailscale interface; use Axum 0.8 {param} path syntax. |
| **Cloud Relay (Optional / BYOC)** | @supabase/supabase-js (pinned exact, lazy-init) | reqwest (Rust) or @supabase/supabase-js | Dormant unless user connects their own Supabase Project URL \+ sb_publishable_... key1. Node 20 dropped in 2.110.0; 2.117.3 is marked safe on changes.watch vs. newer Wait builds; TS 5.0+ required Jan 31, 2027. |

### **ORM Decision: Expo SQLite \+ Drizzle ORM vs. WatermelonDB**

No independent head-to-head benchmark comparing expo-sqlite \+ Drizzle ORM against WatermelonDB on React Native 0.88 was available in the consulted sources; the selection therefore rests on ecosystem compatibility and sync-architecture fit. WatermelonDB's GitHub issue tracker carries open questions around React Native New Architecture / Expo SDK 54+ support and React 19 / React Native 0.81 peer-dependency conflicts, which represents elevated upgrade risk on Expo SDK 58 (React Native 0.88). Furthermore, WatermelonDB imposes its own opinionated row-level dirty-tracking metadata, which creates unnecessary translation overhead when paired with a custom field-level HLC/LWW delta log shared with a Rust desktop peer.  
By contrast, Drizzle ORM is a thin, zero-dependency TypeScript layer (~7.4 kB minified and gzipped per the project's npm listing) that emits transparent SQL directly against expo-sqlite (drizzle-orm/expo-sqlite). It provides generated .sql migration files via drizzle-kit that bundle cleanly into Metro, supports live reactive queries and drizzle-studio-expo for on-device debugging, integrates with Zod for schema-aligned form validation, and lets mobile and desktop share identical SQL tables, indexes, and hlc_changes ledger logic. Because drizzle-orm@1.0.0-rc.6 remains a release candidate with breaking changes to codecs and Relational Queries v2, production builds should lock strictly to **0.45.4**.

### **Styling Decision: NativeWind v4.2.7 vs. v5 RC**

Although NativeWind v5 introduces Tailwind CSS v4 compatibility (CSS-first @theme config and PostCSS), **nativewind@5.0.0-rc.2** (paired with exact pin react-native-css@4.0.0-rc.1) remains a pre-release candidate built with Reanimated 4.7.1 and Worklets 0.13.0, while the v5 installation docs list Expo 57 as the tested target. Moving to v5 also mandates an exact lightningcss@1.30.1 override and unlayered @import "tailwindcss/utilities.css" ordering to avoid React Native Web CSS cascade bugs. For predictable shipping velocity on Expo SDK 58, **default to nativewind@4.2.7** (react-native-css-interop@0.2.7, Tailwind CSS ^3.4.17). Store semantic color, spacing, and typography tokens in a shared JS preset consumed by both mobile (tailwind.config.js) and desktop so a future migration to NativeWind v5 stays contained once it reaches stable GA.

### **Expo SDK 58 Breaking Changes and Supply-Chain Guardrails**

Bootstrapping on Expo SDK 58 introduces four non-trivial behavioral shifts that should be configured on day one:

> 1. **iOS 27 Scene-Based Life Cycle and Liquid Glass Headers:** SDK 58 mandates the UIKit scene-based life cycle and makes iPhone apps resizable. Any config plugin expecting the legacy AppDelegate startup pattern can silently skip initialization and crash on cold launch. Additionally, Expo Router 58 uses transparent Liquid Glass Stack headers on iOS 26+ by default; add contentInsetAdjustmentBehavior="automatic" on root scroll views or set headerTransparent: false on non-scrolling screens.  
> 2. **Expo Router 58 Navigation Contract:** Always push complete href pathnames via useRouter() (screen, params, and initial no longer construct nested state), replace removed initialRouteName with export const unstable_settings \= { anchor: 'index' }, remove redirect and initialParams from layout screen declarations, declare every tab/drawer screen explicitly, and replace freezeOnBlur with activityEnabled. Set web.output: "static" explicitly if building static assets, because SDK 58 defaults to "server".  
> 3. **Android R8 Crash Workaround for expo-background-task:** R8 minification is enabled by default in SDK 58 Android release builds. Under expo-background-task@58.0.11, R8 strips constructors for WorkDatabase_Impl, OverwritingInputMerger, and ArrayCreatingInputMerger, causing native startup crashes before React Native mounts. Append these rules via an Expo config plugin into android/app/proguard-rules.pro:  
>    Code snippet  
>    -keep class * extends androidx.room.RoomDatabase { <init>(); }  
>    -keep class * extends androidx.work.InputMerger { <init>(); }

> 4. **Package Supply-Chain Hygiene:** Following 2026 npm supply-chain guidance from Supabase, pin exact versions (no ^ or ~) for auth, crypto, sync, and database libraries, enforce a 7-day release quarantine (minimumReleaseAge: 10080 in pnpm-workspace.yaml or min-release-age=7 in .npmrc), block arbitrary install lifecycle scripts (allowBuilds / ignore-scripts=true), verify the @supabase/ scope on every Supabase package, commit lockfiles with --frozen-lockfile in CI, and run npm audit signatures. Note that changes.watch labels @supabase/supabase-js@2.119.2–2.120.0 as Wait (and 2.118.0 altered select('*') with computed fields), so pinning to a verified build such as 2.117.3 until newer releases clear quarantine reduces upgrade churn.

## **2. System Architecture and Repository Layout**

Structure the project as a **pnpm monorepo** so domain types, validation schemas, HLC math, conflict resolution, and design tokens remain single-sourced across React Native and the Tauri desktop frontend. Rust desktop code mirrors only the storage, encryption, filesystem, and network transport layers.

| Workspace Path | Responsibility | Consumers |
| :---- | :---- | :---- |
| apps/mobile | Expo SDK 58 app (Router, NativeWind, expo-sqlite, expo-camera, MMKV, SecureStore, background sync). | iOS / Android |
| apps/desktop | Tauri v2 (src-tauri in Rust \+ React/Vite frontend, rusqlite, embedded Axum 0.8.9 sync server). | Windows / macOS / Linux |
| packages/shared-schema | Canonical Drizzle SQLite schema, SQL migration files, integer currency helpers, and seed defaults. | Mobile, Desktop TS tests |
| packages/sync-core | Pure TypeScript HLC generator/parser, field-level LWW merge engine, SHA-256 CAS path resolver, delta wire types, and pluggable CloudRelayProvider interface. | Mobile, Desktop UI, Contract Tests |
| packages/validation | Shared Zod 4.6.7 schemas for accounts, transactions, receipt line items, budgets, recurring bills, cloud connection settings, and sync payloads. | Mobile & Desktop forms \+ API boundary |
| packages/ui-tokens | Semantic Tailwind color palette, spacing scale, currency formatting utilities, and logo fallback rules. | Mobile (NativeWind), Desktop (Tailwind) |
| supabase/ | **Optional** self-hostable starter SQL migrations (relay tables, RLS policies, Storage bucket rules, and Edge Function templates) for users who choose to connect their own Supabase project. | Optional BYO Cloud Relay |

### **State Ownership Separation**

Enforcing clear ownership boundaries prevents dual-source-of-truth bugs between storage engines and UI state. **SQLite** (via Drizzle on mobile and rusqlite on desktop) owns all durable domain state—institutions, accounts, transactions, line items, receipts, budgets, recurring bills, hlc_changes, and sync_cursors. UI lists read via indexed SQL queries rather than persisted memory blobs.  
For synchronous, non-secret preferences and fast-read boot metadata (theme mode, active currency display, last selected account filter, compact list density, sync_mode [local_only / tailscale_only / tailscale_plus_cloud], last_sync_attempt_ts, and preferred_tailscale_host), use **MMKV v4** on mobile and **tauri-plugin-store@2.5.1** on desktop. Enable compareBeforeSet: true on MMKV to avoid redundant disk writes, and validate New Architecture builds against duplicate JSI installation crashes if additional TurboModules are added. When cloud sync is disabled (the default), no outbound relay requests are ever scheduled or made. Secrets—the 256-bit SQLCipher master key, the shared household/device pairing secret (used for HMAC signing on Tailscale P2P requests), and **optional** user-supplied cloud database credentials (Supabase Project URL, sb_publishable_... key, and session tokens)—live strictly inside **expo-secure-store** (with requireConfirmation on Android where biometric confirmation is warranted) and **tauri-plugin-stronghold@2.4.0** or the OS keyring on desktop. **Zustand** holds strictly ephemeral runtime state: modal flags, active multi-select IDs, toast queue, current transport badge (local_only / tailscale_p2p / supabase_relay / offline), and a monotonic dbRevision counter incremented after local writes or incoming sync batches to trigger targeted re-queries.

### **Tauri v2 Security and IPC Model**

Use Tauri v2's fine-grained Access Control List (ACL) capabilities (src-tauri/capabilities/default.json) to scope plugin permissions strictly to the main webview window. Keep SQLCipher database handles and the Axum sync listener purely inside Rust AppState, exposing only typed #[tauri::command] endpoints for ledger queries, mutations, media ingestion, and sync triggers. Tauri v2.12+ binds IPC channel queue entries to the originating webview (GHSA-w28w-mhc8-qvjv), preventing cross-webview leakage if auxiliary windows are later added. Restrict tauri-plugin-fs scopes strictly to the app data CAS media directory rather than enabling broad filesystem access from the frontend.

## **3. Shared Conflict-Safe SQLite Schema and Security**

Every syncable table participates in a uniform conflict-safe contract so mobile and desktop can merge edits made weeks apart while offline without losing individual fields or corrupting balances.

### **Core Modeling Invariants**

All monetary values are stored as **INTEGER minor units** (e.g., 125050 for PHP 1,250.50 or USD 1,250.50) paired with an ISO-4217 currency_code (TEXT), never floating-point REAL values. Primary keys use client-generated **UUIDv7** (time-ordered) strings (TEXT PRIMARY KEY) so offline inserts across devices never collide. Every syncable entity carries a nullable deleted_at INTEGER (Unix epoch milliseconds) soft-delete tombstone; because hlc_changes records an independent HLC timestamp for deleted_at (just like any other column), no redundant deleted_hlc column is required. Hard deletion occurs only during explicit tombstone garbage collection after all known peers advance past the deletion HLC.  
Because no bank APIs are used, manual account balances rely on opening_balance_minor and deterministic SQL summation: opening_balance_minor \+ SUM(signed inflows/outflows). When a user manually edits an account's current balance, the app offers two explicit actions: **Adjust via Reconciliation Transaction** (recommended—inserts a signed adjustment transaction equal to target - computed, preserving auditability) or **Override Opening Balance** (updates opening_balance_minor for initial setup). Binary images (receipt scans, bank/e-bank logos) are never stored as SQLite BLOBs; tables store only lowercase hex SHA-256 hashes referencing external files at media/sha256/<first-2-hex>/<sha256>.<ext>.

### **Canonical SQLite DDL (packages/shared-schema)**

Enable PRAGMA journal_mode \= WAL; PRAGMA foreign_keys \= ON; PRAGMA busy_timeout \= 5000; immediately after opening and unlocking the database. Tables below are ordered to satisfy foreign-key declarations cleanly without forward references.

SQL  
CREATE TABLE devices (  
  id TEXT PRIMARY KEY,  
  name TEXT NOT NULL,  
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'linux')),  
  tailscale_dns TEXT,  
  tailscale_ip TEXT,  
  last_seen_at INTEGER,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE media_assets (  
  sha256 TEXT PRIMARY KEY,  
  mime_type TEXT NOT NULL,  
  byte_size INTEGER NOT NULL,  
  width INTEGER,  
  height INTEGER,  
  ext TEXT NOT NULL,  
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'bank_logo', 'avatar', 'attachment')),  
  source_url TEXT,  
  created_at INTEGER NOT NULL,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE institutions (  
  id TEXT PRIMARY KEY,  
  name TEXT NOT NULL,  
  short_name TEXT,  
  kind TEXT NOT NULL CHECK (kind IN ('bank', 'ewallet', 'cash', 'credit', 'investment', 'other')),  
  brand_color TEXT,  
  logo_mode TEXT NOT NULL CHECK (logo_mode IN ('preset', 'url', 'local', 'none')),  
  logo_url TEXT,  
  logo_media_sha256 TEXT REFERENCES media_assets(sha256),  
  is_archived INTEGER NOT NULL DEFAULT 0,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE accounts (  
  id TEXT PRIMARY KEY,  
  institution_id TEXT NOT NULL REFERENCES institutions(id),  
  name TEXT NOT NULL,  
  account_number_last4 TEXT,  
  account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings', 'ewallet', 'cash', 'credit_card', 'loan')),  
  currency_code TEXT NOT NULL,  
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,  
  opening_balance_date INTEGER NOT NULL,  
  credit_limit_minor INTEGER,  
  include_in_net_worth INTEGER NOT NULL DEFAULT 1,  
  sort_order INTEGER NOT NULL DEFAULT 0,  
  notes TEXT,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE categories (  
  id TEXT PRIMARY KEY,  
  parent_id TEXT REFERENCES categories(id),  
  name TEXT NOT NULL,  
  direction TEXT NOT NULL CHECK (direction IN ('expense', 'income', 'both')),  
  icon_name TEXT NOT NULL,  
  color_hex TEXT NOT NULL,  
  sort_order INTEGER NOT NULL DEFAULT 0,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE recurring_bills (  
  id TEXT PRIMARY KEY,  
  name TEXT NOT NULL,  
  account_id TEXT REFERENCES accounts(id),  
  category_id TEXT REFERENCES categories(id),  
  merchant TEXT,  
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),  
  currency_code TEXT NOT NULL,  
  cadence_unit TEXT NOT NULL CHECK (cadence_unit IN ('day', 'week', 'month', 'year')),  
  cadence_interval INTEGER NOT NULL DEFAULT 1,  
  anchor_date_ymd TEXT NOT NULL,  
  next_due_ymd TEXT NOT NULL,  
  remind_days_before INTEGER NOT NULL DEFAULT 3,  
  remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',  
  is_auto_pay INTEGER NOT NULL DEFAULT 0,  
  is_paused INTEGER NOT NULL DEFAULT 0,  
  notes TEXT,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE transactions (  
  id TEXT PRIMARY KEY,  
  account_id TEXT NOT NULL REFERENCES accounts(id),  
  transfer_peer_account_id TEXT REFERENCES accounts(id),  
  transfer_group_id TEXT,  
  category_id TEXT REFERENCES categories(id),  
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer_out', 'transfer_in', 'adjustment')),  
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),  
  currency_code TEXT NOT NULL,  
  occurred_at INTEGER NOT NULL,  
  merchant TEXT,  
  title TEXT NOT NULL,  
  notes TEXT,  
  status TEXT NOT NULL DEFAULT 'cleared' CHECK (status IN ('pending', 'cleared', 'reconciled')),  
  recurring_bill_id TEXT REFERENCES recurring_bills(id),  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);  
CREATE INDEX idx_tx_account_date ON transactions(account_id, occurred_at DESC) WHERE deleted_at IS NULL;  
CREATE INDEX idx_tx_category_date ON transactions(category_id, occurred_at DESC) WHERE deleted_at IS NULL;  
CREATE INDEX idx_tx_transfer_group ON transactions(transfer_group_id) WHERE transfer_group_id IS NOT NULL;

CREATE TABLE transaction_items (  
  id TEXT PRIMARY KEY,  
  transaction_id TEXT NOT NULL REFERENCES transactions(id),  
  category_id TEXT REFERENCES categories(id),  
  name TEXT NOT NULL,  
  quantity_milli INTEGER NOT NULL DEFAULT 1000,  
  unit_label TEXT,  
  unit_price_minor INTEGER NOT NULL,  
  line_total_minor INTEGER NOT NULL,  
  sku_or_note TEXT,  
  sort_order INTEGER NOT NULL DEFAULT 0,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);  
CREATE INDEX idx_tx_items_tx ON transaction_items(transaction_id) WHERE deleted_at IS NULL;

CREATE TABLE transaction_receipts (  
  id TEXT PRIMARY KEY,  
  transaction_id TEXT NOT NULL REFERENCES transactions(id),  
  media_sha256 TEXT NOT NULL REFERENCES media_assets(sha256),  
  page_index INTEGER NOT NULL DEFAULT 0,  
  caption TEXT,  
  ocr_text TEXT,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);  
CREATE INDEX idx_tx_receipts_tx ON transaction_receipts(transaction_id) WHERE deleted_at IS NULL;

CREATE TABLE budgets (  
  id TEXT PRIMARY KEY,  
  name TEXT NOT NULL,  
  period_type TEXT NOT NULL CHECK (period_type IN ('monthly', 'biweekly', 'weekly', 'custom')),  
  start_day INTEGER NOT NULL DEFAULT 1,  
  currency_code TEXT NOT NULL,  
  rollover_enabled INTEGER NOT NULL DEFAULT 0,  
  total_limit_minor INTEGER,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);

CREATE TABLE budget_allocations (  
  id TEXT PRIMARY KEY,  
  budget_id TEXT NOT NULL REFERENCES budgets(id),  
  category_id TEXT NOT NULL REFERENCES categories(id),  
  limit_minor INTEGER NOT NULL CHECK (limit_minor >= 0),  
  alert_threshold_pct INTEGER NOT NULL DEFAULT 80,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);  
CREATE UNIQUE INDEX idx_budget_alloc_unique ON budget_allocations(budget_id, category_id) WHERE deleted_at IS NULL;

CREATE TABLE bill_occurrences (  
  id TEXT PRIMARY KEY,  
  recurring_bill_id TEXT NOT NULL REFERENCES recurring_bills(id),  
  due_ymd TEXT NOT NULL,  
  expected_amount_minor INTEGER NOT NULL,  
  state TEXT NOT NULL CHECK (state IN ('upcoming', 'paid', 'skipped')),  
  paid_transaction_id TEXT REFERENCES transactions(id),  
  paid_at INTEGER,  
  updated_hlc TEXT NOT NULL,  
  deleted_at INTEGER  
);  
CREATE UNIQUE INDEX idx_bill_occ_unique ON bill_occurrences(recurring_bill_id, due_ymd) WHERE deleted_at IS NULL;

-- Field-level LWW mutation log (append-only outbox & inbox)  
CREATE TABLE hlc_changes (  
  hlc TEXT NOT NULL,  
  table_name TEXT NOT NULL,  
  row_id TEXT NOT NULL,  
  column_name TEXT NOT NULL,  
  value_json TEXT,  
  origin_device_id TEXT NOT NULL,  
  applied_locally INTEGER NOT NULL DEFAULT 1,  
  PRIMARY KEY (table_name, row_id, column_name, hlc)  
);  
CREATE INDEX idx_hlc_changes_seq ON hlc_changes(hlc ASC);

-- Local-only metadata: never emitted into hlc_changes  
CREATE TABLE sync_cursors (  
  peer_key TEXT PRIMARY KEY, -- e.g. 'tailscale:<device_id>' or optional 'supabase:<project_ref>'  
  last_pulled_hlc TEXT NOT NULL,  
  last_pushed_hlc TEXT NOT NULL,  
  last_success_at INTEGER,  
  last_error TEXT  
);

CREATE TABLE local_media_state (  
  sha256 TEXT PRIMARY KEY REFERENCES media_assets(sha256),  
  local_path TEXT,  
  uploaded_to_relay INTEGER NOT NULL DEFAULT 0,  
  verified_at INTEGER  
);

Transfers are modeled as a paired transfer_out and transfer_in sharing a transfer_group_id, keeping single-account balance aggregation fast and accurate across currencies.

### **Encryption at Rest and SQLCipher Security Notes**

On mobile, enable SQLCipher via the expo-sqlite config plugin in app.json ("useSQLCipher": true, "enableFTS": true) and run npx expo prebuild. Because SQLCipher does not run inside Expo Go and plain SQLite **silently ignores PRAGMA key without raising an error**, run a mandatory startup assertion before unlocking the ledger:

TypeScript  
const cipher \= await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');  
if (!cipher?.cipher_version) {  
  throw new Error('SQLCipher unavailable: refusing to store unencrypted financial data.');  
}  
await db.execAsync(`PRAGMA key \= '\${escapedKey}'`);

Two platform caveats apply on Apple devices. First, community practitioner guidance notes that shipping SQLCipher on iOS may require annual encryption self-classification reporting. Second, on Apple platforms other than tvOS, expo-sqlite places the database in the application documents directory, which iCloud Backup may include by default. Because the database is encrypted with a random key stored in expo-secure-store, provide an explicit encrypted backup export/restore flow rather than relying solely on OS cloud backups.  
On desktop, use rusqlite with bundled-sqlcipher rather than tauri-plugin-sql. Account for **RUSTSEC-2026-0459 / CVE-2026-119375** (CVSS 6.8, published October 30, 2026): libsqlite3-sys releases 0.6.0–0.38.2 bundled SQLite versions earlier than 3.54.0, which can return uninitialized page-cache memory when opening a database file together with a crafted sibling -wal file of mismatched page size. While standard bundled is patched in libsqlite3-sys 0.39.1 (SQLite 3.54.1, rusqlite 0.41), the bundled-sqlcipher feature in 0.39.0 and 0.39.1 pinned sqlcipher-src \=419.0.6 (SQLite 3.53.4), leaving it affected. Two mitigations close this exposure: **never open untrusted or synced raw .db/-wal file pairs** (devices exchange only authenticated logical HLC JSON deltas), and track sqlcipher-src updates to upgrade once SQLite >=3.54.0 is bundled.

### **Drizzle ORM Migration Pipeline**

Configure babel-plugin-inline-import for .sql files in babel.config.js and add 'sql' to resolver.sourceExts in metro.config.js. Generate migrations with drizzle-kit generate and apply them inside a startup transaction before mounting the Expo Router tree. During development, launch drizzle-studio-expo directly from Expo CLI to inspect the encrypted dev database.

## **4. Hybrid Sync Engine: HLC Delta Sync, Field-Level LWW, and Media**

Synchronization operates at the **column (field) level**, never overwriting whole rows on conflict. If the user edits a transaction's notes on desktop while offline and simultaneously updates its category_id on mobile, both changes converge cleanly.

### **Hybrid Logical Clock (HLC) Format**

Encode every HLC timestamp as a fixed-width, lexicographically sortable ASCII string formatted as <15-digit zero-padded wall_ms>-<4-digit hex logical_counter>-<device_id> (for example, 001766148000000-000a-0193c9f2a1b4). On a local write (hlcTick()), let now \= Date.now(): if now > last_wall, advance last_wall \= now and reset last_counter \= 0; otherwise increment last_counter \+= 1. On receiving a remote HLC (hlcMerge(remote)), parse (r_wall, r_counter), compute new_wall \= max(now, last_wall, r_wall), reset last_counter to 0 if new_wall strictly exceeded both, set max(last_counter, r_counter) \+ 1 if both matched new_wall, or increment whichever clock matched new_wall. Reject remote timestamps drifting more than \+24 hours ahead of local UTC to protect against misconfigured device clocks.

### **Field-Level LWW Merge Algorithm**

Every local mutation runs inside a single SQLite transaction that updates the domain table row, bumps updated_hlc, and appends one hlc_changes row per modified column (excluding updated_hlc, which is derived as the maximum HLC applied to that row). On receiving a batch of remote hlc_changes:

> 1. Sort incoming changes deterministically by (hlc ASC, origin_device_id ASC).  
> 2. For each change (table_name, row_id, column_name, value_json, hlc), validate table_name and column_name against a strict compile-time allowlist (defending against SQL injection on dynamic identifiers).  
> 3. Query SELECT MAX(hlc) FROM hlc_changes WHERE table_name \= ? AND row_id \= ? AND column_name \= ?, then insert the incoming row with INSERT OR IGNORE for idempotency across overlapping P2P and cloud-relay deliveries.  
> 4. If the incoming hlc is strictly greater than the previously stored max HLC for that (table_name, row_id, column_name), apply the column update to the domain table and advance row.updated_hlc \= max(row.updated_hlc, hlc). For new rows not yet present locally, buffer all incoming columns for that row_id within the transaction and execute an INSERT with PRAGMA defer_foreign_keys \= ON; so parent/child rows arriving out of order converge atomically.  
> 5. Advance sync_cursors.last_pulled_hlc only after the SQLite transaction commits, call hlcMerge() on the maximum received HLC, and bump Zustand dbRevision.

If two devices simultaneously mark the same recurring bill occurrence paid while offline, field-level LWW on bill_occurrences.state preserves one paid_transaction_id link while the second transaction remains visible in transactions; surface a lightweight "Duplicate Bill Payment Detected" reconciliation banner whenever two active transactions share the same recurring_bill_id and due-period window. Similarly, media_assets deletions use deleted_at soft tombstones and defer physical file deletion until verified unreferenced across all active transaction_receipts and institutions.

### **SHA-256 Content-Addressed Media Pipeline**

Both scanned receipts and bank/e-bank logos share one immutable, deduplicated Content-Addressed Store (CAS):

> 1. **Capture or Select:** On mobile, use SDK 58's CameraView.scanDocumentAsync for multi-page receipt scanning or the system image picker for logos and existing photos. On desktop, use tauri-plugin-dialog@2.9.0.  
> 2. **Normalize:** On mobile, resize receipts to max width 1600px and compress to WebP (compress: 0.8, format: SaveFormat.WEBP) in one pass via expo-image-manipulator. Resize raster bank logos to max 512×512px preserving aspect ratio, keeping vector .svg marks intact (using expo-image's svgVariables prop if theming monochrome SVGs).  
> 3. **Digest:** Compute lowercase hex SHA-256 on mobile with SDK 58's native expo-file-system File.digest(), and on desktop with Rust's streaming sha2 crate.  
> 4. **Store and Deduplicate:** Write atomically to <app_data>/media/sha256/<hash[0..2]>/<hash>.<ext>. If a matching file already exists with equal byte_size, skip writing and reuse the hash. Insert into media_assets and local_media_state (uploaded_to_relay \= 0).  
> 5. **Custom/Official Logo URL Mode:** When a user enters a bank/e-bank logo URL, validate the https:// scheme, fetch bytes with a size cap (2 MB) and MIME check (image/png, image/jpeg, image/webp, image/svg+xml), ingest the bytes into the local CAS, and populate **both** logo_url and logo_media_sha256 so the logo renders offline indefinitely while keeping URL provenance.

### **Hybrid Transport: Local-Only Default, Tailscale P2P, and Optional User-Connected Cloud Relay**

Because no central server is required, the sync engine supports three user-selectable modes via a pluggable CloudRelayProvider interface defined in packages/sync-core:

* **Local-Only (Default):** Zero outbound sync traffic; all data stays encrypted inside local SQLite with manual encrypted backup exports.  
* **Tailscale P2P (No Cloud):** Direct phone-to-laptop sync over the user's OS Tailscale tailnet using an embedded Axum 0.8.9 listener inside the Tauri desktop app.  
* **Tailscale P2P \+ Optional User-Connected Online Database (Bring-Your-Own-Supabase):** Users who want asynchronous cloud sync while their laptop is asleep can optionally plug in their **own** Supabase project credentials (with the CloudRelayProvider interface keeping the door open for additional self-hosted adapters later).

Avoid embedding Go tsnet directly inside the Expo iOS/Android binary; upstream tsnet disables certificate endpoints on iOS and Android, adding significant mobile VPN-extension complexity. Instead, rely on the **official OS Tailscale client** (which supports VPN-on-Demand on iOS and Android) alongside an embedded **Axum 0.8.9** HTTP server inside the Tauri desktop app bound strictly to the desktop's Tailscale interface (100.64.0.0/10 / MagicDNS hostname) on a configurable port (e.g., 47821).

#### **Embedded Desktop Axum 0.8.9 Routes**

Axum 0.8 replaced legacy :param syntax with {param} (via matchit 0.8) and eliminated the need for #[async_trait] on custom extractors. Protect every route except /v1/health with HMAC-SHA256 bearer middleware verified against the paired household secret (X-Device-Id, X-Timestamp, X-Signature), rejecting timestamps older than 120 seconds.

| Method & Route (Axum 0.8) | Payload / Behavior | Purpose |
| :---- | :---- | :---- |
| GET /v1/health | Returns { device_id, schema_version, max_hlc, app_version }. | Fast 1.5s probe to confirm Tailscale P2P reachability. |
| POST /v1/sync/pull | Body: { since_hlc, limit: 500 }. Returns ordered hlc_changes[] \+ has_more. | Paginated delta pull from desktop to mobile. |
| POST /v1/sync/push | Body: { changes: HlcChange[], origin_device_id }. Returns { accepted_count, server_max_hlc }. | Idempotent delta push from mobile to desktop. |
| HEAD /v1/media/{sha256} | Returns 200 OK if blob exists locally on desktop CAS, 404 otherwise. | Avoids redundant binary uploads. |
| GET /v1/media/{sha256} | Streams immutable WebP/PNG/SVG blob with Cache-Control: immutable. | Direct LAN/Tailscale receipt & logo download. |
| PUT /v1/media/{sha256} | Streams upload to temp file, recomputes SHA-256 server-side, atomically commits on match. | Direct LAN/Tailscale receipt & logo upload. |

#### **Optional Bring-Your-Own-Supabase Cloud-Relay Adapter**

Instead of bundling hard-coded developer keys or requiring an app-operated backend, initialize @supabase/supabase-js dynamically at runtime (createClient(userProjectUrl, userPublishableKey)) **only** when the user explicitly configures their own Supabase project1.  
Key implementation requirements for user-supplied Supabase connections:

* **Publishable Keys Only (Never Secret/Service-Role Keys):** Supabase is deprecating legacy JWT-based anon and service_role keys (late 2026 / early 2027) in favor of sb_publishable_... and sb_secret_... keys1. Because sb_secret_... (like service_role) bypasses Row Level Security (BYPASSRLS), the app **must strictly require** a sb_publishable_... key for mobile/desktop clients and reject any sb_secret_... or service_role value pasted into Settings1.  
* **Header & Edge Function Compatibility:** Publishable keys are not JWTs, so send them on the apikey header rather than Authorization: Bearer (passing the signed-in user's Supabase Auth JWT separately in Authorization)2. Any optional Edge Functions deployed by the user must authorize callers explicitly in code rather than relying solely on the legacy verify_jwt check2.  
* **User-Side Schema & Mandatory RLS:** Ship a copy-pasteable / downloadable SQL setup script (supabase/setup.sql) containing public.sync_changes (indexed by (user_id, hlc)), the pull_sync_changes(p_since_hlc text, p_limit int) RPC, and a private Storage bucket (public: false). Enforce **Row-Level Security (auth.uid() \= user_id)** on every table in that script, because a publishable key is only safe when RLS protects every exposed table2.  
* **Connection Check & Realtime Limits:** To verify a user's publishable key during setup, query /auth/v1/health or a table route—avoid GET /rest/v1/ (the OpenAPI root returns 401 for publishable keys)2. If optional Realtime wake-ups are enabled later, require Supabase Auth sign-in because unauthenticated public Realtime connections expire after 24 hours2.  
* **Zero-Knowledge Relay Encryption:** Because the user's Supabase project serves purely as a blind relay, encrypt value_json client-side with AES-256-GCM (or XChaCha20-Poly1305) using a user-controlled sync key stored in SecureStore/Stronghold before uploading, and apply the same envelope encryption to receipt blobs uploaded to their private bucket. When the desktop wakes and reconnects to Tailscale, it drains any cloud-relay deltas posted while it was offline, enabling periodic relay compaction (e.g., pruning rows older than 90 days once all active devices advance their cursors).

#### **Transport Selection and Background Scheduling**

On foreground resume, write completion (debounced 2s), or manual pull-to-refresh, execute this sync sequence:

> 1. If sync_mode \=== 'local_only', stop immediately—no network requests occur.  
> 2. Probe GET /v1/health on the configured Tailscale peer(s) with a 1.5s timeout.  
> 3. If reachable, run push -> pull -> media HEAD/PUT/GET directly over Tailscale for zero cloud egress.  
> 4. If Tailscale is unreachable, internet is available, **and** the user has configured and enabled an optional cloud relay (e.g., their own Supabase project), run relay push -> pull and transfer only missing local_media_state blobs (honoring a user toggle for "Upload Receipts on Wi-Fi Only").  
> 5. Schedule periodic mobile catch-up (only when Tailscale or an optional cloud relay is enabled) using **expo-background-task** (Android WorkManager / iOS BGTaskScheduler), **never** the deprecated expo-background-fetch. Because mobile operating systems defer background tasks based on battery and network conditions, always trigger an immediate foreground sync on app launch and resume.

## **5. Core Feature Modules and UX Specifications**

### **Banks, E-Banks, and Manual Balances**

Users create institutions (bank, ewallet, cash, credit, etc.) with brand color and logo selection: pick from bundled Lucide/vector presets, paste an official/custom image URL (downloaded into local CAS for offline rendering), or upload a local image from the device gallery or filesystem. Under each institution, users manage one or more accounts with manual opening_balance_minor, currency, and optional last-4 digits. Account cards show computed current balance, net monthly cash flow, and a **"Reconcile Balance"** action that computes delta \= entered_balance - computed_balance and inserts an explicit adjustment transaction to preserve full auditability.

### **Expenses, Transfers, and Itemized Receipts**

The quick-entry sheet validates amounts, dates, categories, and optional transfers via shared Zod 4.6.7 schemas wired to React Hook Form v8 (@hookform/resolvers v4+). Users can attach multiple receipt pages via SDK 58's CameraView.scanDocumentAsync and preview them natively with File.preview() / File.canPreview(). An optional **Itemized Breakdown** editor captures line items (name, quantity, unit_price, and per-item category override); Zod displays a live difference comparing SUM(line_total_minor) against the parent transaction's amount_minor so tax, tip, or discounts are explicitly accounted for rather than silently dropped.

### **Budgets and Envelopes**

Budgets support monthly, biweekly, weekly, or custom cycle windows with optional rollover. Spending totals are computed on demand via a single Drizzle SQL aggregation query joining budget_allocations against active transactions (respecting itemized transaction_items.category_id overrides where present so mixed receipts split accurately across budgets). Visual burn-rate bars highlight crossing the user's alert_threshold_pct (default 80%) and 100% hard limit.

### **Recurring Bills and Alarm-Grade Notifications**

Each recurring_bill defines a cadence (day, week, month, or year, plus interval and anchor date) and generates bill_occurrences across a rolling 90-day horizon. On mobile, schedule local reminders via expo-notifications: pass delivery: 'alarmClock' on Android date triggers so OEM battery policies do not defer time-critical bill alerts (AlarmManager.setAlarmClock()), and group iOS alerts using threadIdentifier: 'recurring-bills'. A one-tap **"Mark Paid"** action inserts the linked transaction, updates bill_occurrences.state \= 'paid', attaches paid_transaction_id, and advances next_due_ymd inside one atomic SQLite transaction.

### **Optional Cloud Sync Setup (Settings > Sync & Online Database)**

By default, new installs start in **Local-Only** mode with zero sign-up prompts or external accounts required. Users who want online syncing across devices can navigate to **Settings > Sync & Online Database** to:

> 1. Select a sync mode: **Local-Only**, **Tailscale P2P Only**, or **Tailscale \+ Online Database (Supabase)**.  
> 2. Copy or export the bundled supabase/setup.sql script to run once in their own Supabase SQL Editor (creating sync_changes, the RPC, private Storage bucket, and RLS policies).  
> 3. Enter their **Project URL** (https://<ref>.supabase.co) and **Publishable Key** (sb_publishable_...). Client-side Zod validation blocks accidental entry of sb_secret_... or service_role keys3.  
> 4. Optionally generate or scan a QR code to transfer the **Project URL \+ Publishable Key \+ E2EE sync passphrase** securely to their paired phone or desktop device without retyping.  
> 5. Tap **Test Connection** (probing /auth/v1/health or a table route rather than /rest/v1/)2, sign in via Supabase Auth if using user-scoped RLS, or tap **Disconnect & Clear Credentials** at any time to revert cleanly to Local-Only or Tailscale-only mode without deleting local SQLite data.

### **Desktop Productivity Features (Tauri v2)**

Capitalize on desktop ergonomics with tauri-plugin-single-instance@2.5.5 (preventing concurrent SQLite writers across duplicate launches), optional tauri-plugin-autostart@2.7.0 (keeping the Tailscale Axum sync listener available in the system tray), keyboard-first transaction entry (Cmd/Ctrl+K command bar), split-pane ledger and high-resolution receipt viewer, and offline CSV/JSON/encrypted-archive export via tauri-plugin-dialog@2.9.0.

## **6. Phased Implementation Roadmap and Verification Checklist**

| Phase | Scope & Key Deliverables | Exit / Acceptance Criteria |
| :---- | :---- | :---- |
| **Phase 1: Monorepo & Schema Foundation** | Initialize pnpm workspace, Expo SDK 58 (58.0.26+), NativeWind 4.2.7, Tauri 2.13.1, shared drizzle-orm@0.45.4 schema, packages/validation (Zod 4.6.7), packages/sync-core (HLC \+ LWW \+ CloudRelayProvider interface), supply-chain .npmrc/pnpm-workspace.yaml rules. | expo-doctor clean; iOS 27 Simulator \+ Android emulator launch; Tauri dev window opens; property tests confirm HLC \+ LWW commutativity and idempotency. |
| **Phase 2: Encrypted Local Persistence** | Configure expo-sqlite SQLCipher (useSQLCipher: true) \+ PRAGMA cipher_version guard; wire Rust rusqlite (bundled-sqlcipher) \+ Stronghold/SecureStore key provisioning; implement Drizzle migration runner \+ hlc_changes writer wrapper. | Dev builds on iOS/Android & Tauri Desktop create encrypted DBs verified unreadable by plain sqlite3; Expo Go safely refuses launch with clear SQLCipher error. |
| **Phase 3: Core Budget Domain & UI** | Build Banks/E-Banks CRUD \+ manual balance reconciliation, logo URL/local CAS ingestion, Transactions \+ Transfers \+ Itemized Receipt editor, CameraView.scanDocumentAsync, WebP compression (expo-image-manipulator), Budgets SQL rollups, Recurring Bills \+ alarmClock notifications. | Complete offline end-to-end CRUD works with airplane mode enabled; all logos and scanned receipts persist across restarts with SHA-256 deduplication verified. |
| **Phase 4: Tailscale P2P Sync (Axum 0.8.9)** | Embed Axum 0.8.9 server in Tauri Rust AppState bound to Tailscale interface; implement device pairing QR/token flow, HMAC auth middleware, /v1/sync/{push,pull}, /v1/media/{sha256}; wire mobile P2P client \+ conflict reconciliation UI. | Concurrent offline edits on distinct fields of the same transaction merge cleanly without data loss; receipt images transfer directly over Tailscale with hash verification. |
| **Phase 5: Optional Cloud-Relay Connector (BYO Supabase)** | Implement the CloudRelayProvider adapter for Supabase using runtime createClient(url, key)1; ship exportable supabase/setup.sql (RLS enabled by default, private Storage bucket, RPC); build **Settings > Sync & Online Database** UI (rejecting sb_secret_... keys4, QR credential pairing, disconnect flow); add client-side E2E payload encryption and expo-background-task fallback (with R8 ProGuard plugin). | App runs fully with zero cloud config; when a user connects their own Supabase project and desktop is asleep/off-LAN, mobile pushes encrypted deltas & receipts, desktop wakes and drains them cleanly, and disconnecting leaves local data intact. |
| **Phase 6: Hardening & Release QA** | Run full Android **R8 minified release build** launch test, iOS 27 Release cold-launch test, clock-skew simulation, large-ledger query profiling (target <100 ms on 50k synthetic rows), encrypted backup export/restore verification, and npm audit signatures CI gate. | Zero crashes on R8 release APK; <100 ms ledger/budget SQL queries on 50k synthetic rows; documented backup restore succeeds on clean install. |

## **7. Key Technical Risks and Mitigations**

| Risk | Severity | Impact & Trigger | Concrete Mitigation |
| :---- | :---- | :---- | :---- |
| **expo-background-task Android R8 Crash** | **High** | Release builds exit before RN renders because R8 strips WorkManager/Room constructors. | Inject -keep ProGuard rules for RoomDatabase and InputMerger via config plugin; mandate minified APK cold-launch smoke test in CI. |
| **Desktop SQLCipher RUSTSEC-2026-0459** | **Medium–High** | bundled-sqlcipher in libsqlite3-sys 0.39.0/0.39.1 links SQLite <3.54.0, vulnerable to crafted -wal page-cache leaks. | Never sync or open untrusted raw .db/-wal file pairs; exchange strictly authenticated logical HLC JSON deltas; monitor sqlcipher-src for SQLite >=3.54.0. |
| **Silent Unencrypted SQLite Fallback** | **High** | Plain SQLite ignores PRAGMA key with no error if useSQLCipher prebuild is missing. | Execute mandatory PRAGMA cipher_version check at boot and hard-abort on null. |
| **User-Supplied Cloud Key Misconfiguration / Missing RLS** | **High** | User accidentally pastes a sb_secret_... / service_role key (bypassing RLS) or skips enabling RLS on their Supabase tables3. | Validate key prefix client-side to block sb_secret_4; ship copy-paste SQL with RLS enabled on every table; verify via /auth/v1/health or table routes instead of /rest/v1/2; encrypt payloads client-side before upload. |
| **iOS 27 Scene Life Cycle & Native Plugins** | **Medium** | Native plugins patching legacy AppDelegate skip setup silently and crash at launch. | Audit every native plugin against SDK 58/iOS 27; verify actual Release simulator launches and read device logs. |
| **Expo SDK 59 Churn / Pin Drift** | **Low–Medium** | SDK 59 Beta launched Dec 16, 2026; older 58.0.7 misses patch fixes. | Pin to latest expo@58.0.x patch (58.0.26+); defer SDK 59 until stable and third-party dependencies align. |
| **NativeWind v5 RC & WatermelonDB Instability** | **Medium** | Pre-release styling compiler bugs or RN New Architecture / peer-dependency issues. | Lock to nativewind@4.2.7 and drizzle-orm@0.45.4; keep RC styling/ORM lines out of production. |
| **Device Clock Skew in LWW** | **Medium** | Far-future device clock causes edits to beat legitimate newer writes. | Enforce HLC bounded drift rejection (+24h sanity cap), display a "System Clock Mismatch" warning, and preserve raw history in hlc_changes. |
| **Tailscale Mobile VPN Sleep / Disconnection** | **Low–Medium** | OS suspends VPN tunnel or desktop sleeps, breaking direct P2P sync. | Use OS Tailscale app (not embedded tsnet) with fast 1.5s health timeout and optional fallback to the user's connected cloud relay if configured. |

#### **Works cited**

> 1. Migrating to publishable and secret API keys | Supabase Docs, [https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys)  
> 2. API keys | Supabase Docs, [https://supabase.com/docs/guides/getting-started/api-keys](https://supabase.com/docs/guides/getting-started/api-keys)  
> 3. Supabase Anon Key: Is It Safe to Expose? RLS and 2026 Keys, [https://www.stingrai.io/blog/supabase-powerful-but-one-misconfiguration-away-from-disaster](https://www.stingrai.io/blog/supabase-powerful-but-one-misconfiguration-away-from-disaster)  
> 4. Supabase is retiring anon and service_role keys by the end of 2026, [https://sekrd.com/blog/supabase-legacy-api-keys-deprecation-2026](https://sekrd.com/blog/supabase-legacy-api-keys-deprecation-2026)  
> 5. Upcoming changes to Supabase API Keys #29260 - GitHub, [https://github.com/orgs/supabase/discussions/29260](https://github.com/orgs/supabase/discussions/29260)  
> 6. Supabase publishable key vs anon key: how to switch (2026), [https://pixelridgeweb.com/blog/supabase-publishable-secret-keys/](https://pixelridgeweb.com/blog/supabase-publishable-secret-keys/)  
> 7. Supabase Security Retro: 2025, [https://supabase.com/blog/supabase-security-2025-retro](https://supabase.com/blog/supabase-security-2025-retro)