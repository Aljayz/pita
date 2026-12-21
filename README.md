# Pita

Pita is an offline-first personal budget tracker for mobile and desktop. Track banks, e-wallets, accounts, transactions, categories, budgets, recurring bills, and receipts. Data stays encrypted on each device and can sync directly over Tailscale or through an optional user-hosted Supabase relay.

The project is a pnpm monorepo built with Expo (React Native) for mobile and Tauri v2 (Rust) for desktop.

## Features

- **Local-first storage:** Encrypted SQLite with SQLCipher on every device.
- **Accounts:** Manage banks, e-wallets, cash, and other institutions with custom logos and balances.
- **Transactions:** Record income, expenses, and transfers with searchable category dropdowns and receipt photos.
- **Budgets and bills:** Create budgets and recurring bills to track spending and upcoming payments.
- **Sync:** Start in local-only mode, sync device-to-device over Tailscale, or connect an optional Supabase project that you own.
- **Themes:** Light and dark appearance.

## Tech Stack

- **Mobile:** Expo SDK 58, React Native, Expo Router, NativeWind, Drizzle ORM, expo-sqlite (SQLCipher), MMKV, SecureStore.
- **Desktop:** Tauri v2, React, Vite, Rust, rusqlite (SQLCipher), Axum embedded sync server.
- **Shared packages:** TypeScript, Zod, Drizzle ORM, Vitest, shared design tokens.
- **Tooling:** pnpm workspaces, TypeScript, Git.

## Repository Layout

```text
apps/
  mobile/                 Expo mobile app
  desktop/                Tauri desktop app and Rust sync server
packages/
  shared-schema/          Shared SQLite schema, migrations, and currency helpers
  sync-core/              HLC delta sync, conflict handling, and relay adapters
  validation/             Shared Zod validation schemas
  ui-tokens/              Shared colors, spacing, and design tokens
supabase/
  setup.sql               Starter SQL for an optional user-hosted Supabase relay
```

## Prerequisites

- **Node.js** 22.13.0 or newer (the repo uses `.nvmrc` with 22.24.0).
- **pnpm** 12.30.1 or newer.
- **Rust** 1.90 or newer and the Tauri v2 system dependencies for desktop development.
- **Android Studio and the Android SDK**, or **Xcode** for native mobile builds.

SQLCipher and camera features need a native development build. Do not use Expo Go.

## Getting Started

Install dependencies from the repository root:

```bash
pnpm install
```

### Mobile

Start the Expo development server:

```bash
pnpm --filter @pita/mobile start
```

Build and run the native Android app:

```bash
pnpm --filter @pita/mobile android
```

Build and run the native iOS app:

```bash
pnpm --filter @pita/mobile ios
```

### Desktop

Run the Tauri desktop app in development:

```bash
pnpm --filter @pita/desktop tauri dev
```

Build a desktop release:

```bash
pnpm release:desktop
```

## Optional Sync Setup

Pita works without any external server by default.

- **Local-only:** All data stays on the device.
- **Tailscale P2P:** The desktop app runs an embedded sync server on port `47821`. Set `PITA_TAILSCALE_BIND` to your Tailscale address, for example `100.x.x.x:47821`.
- **User-hosted Supabase relay:** Run `supabase/setup.sql` in your own Supabase SQL editor, enable Row Level Security on the created tables, then connect the project from the app's Sync settings. Use only a `sb_publishable_...` key in the app. Never put a `sb_secret_...` key or a service role key in a client.

### Environment Variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `PITA_TAILSCALE_BIND` | Desktop | Address and port for the embedded sync server. Default: `0.0.0.0:47821`. |
| `PITA_SYNC_SECRET` | Desktop | Optional initial pairing secret. A secret is generated and stored if unset. |
| `TAURI_DEV_HOST` | Desktop | Optional host for Vite development. |

The live Supabase integration test also accepts `PITA_SUPABASE_URL`, `PITA_SUPABASE_PUBLISHABLE_KEY`, and `PITA_SUPABASE_EMAIL` / `PITA_SUPABASE_PASSWORD` or `PITA_SUPABASE_ACCESS_TOKEN`. Do not commit `.env` files or secrets.

## Scripts

| Command | Description |
| --- | --- |
| `pnpm typecheck` | Run TypeScript checks across all workspaces. |
| `pnpm test` | Run unit tests in workspaces that define them. |
| `pnpm build` | Run available workspace builds, including the desktop frontend. |
| `pnpm release:desktop` | Build the desktop app with Tauri. |
| `pnpm release:android:apk` | Build a local Android release APK. |
| `pnpm release:android:aab` | Build a local Android release AAB. |
| `pnpm audit:signatures` | Verify package signatures. |
| `pnpm --filter @pita/sync-core test:live-supabase` | Run the live Supabase integration test with your own test project. |

## Development Checks

Before opening a pull request, run:

```bash
pnpm typecheck
pnpm test
```

Keep changes focused, avoid committing secrets or generated build files, and use clear Conventional Commit messages without AI attribution trailers.
