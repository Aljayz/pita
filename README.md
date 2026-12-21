# Pita

Pita is an offline-first personal budget tracker for mobile and desktop. Track banks, e-wallets, accounts, transactions, transfers, categories, budgets, recurring bills, and receipts. Data stays encrypted on each device and can sync directly with your desktop over Tailscale or your local network.

The project is a pnpm monorepo built with Expo (React Native) for mobile and Tauri v2 (Rust) for desktop.

## Features

- **Local-first storage:** Encrypted SQLite with SQLCipher on every device.
- **Accounts:** Manage banks, e-wallets, cash, and other institutions with custom logos. Edit balances with a reconciliation transaction or an opening-balance override.
- **Transactions and transfers:** Record income and expenses with searchable category dropdowns and receipt photos. Transfers use paired entries that keep both account balances correct.
- **Budgets and bills:** Create budgets with period windows, rollover, category limits, and alert thresholds. Create recurring bills with upcoming occurrences, pause or delete them, and use the atomic Mark Paid action.
- **Plan view:** Mobile and desktop show upcoming bills and budget progress. The Plan tab shows a dot when a bill is due soon or overdue.
- **Sync:** Use local-only mode or sync directly with your desktop over Tailscale or your local network. Pair with a QR code or a manual URL and pairing code.
- **Themes:** Light, dark, and system appearance.

Pita has no cloud backend and sends no data to any third-party service.

## Tech Stack

- **Mobile:** Expo SDK 58, React Native, Expo Router, NativeWind, Drizzle ORM, expo-sqlite (SQLCipher), MMKV, SecureStore, expo-camera, expo-notifications, expo-background-task.
- **Desktop:** Tauri v2, React, Vite, Tailwind CSS, Rust, rusqlite (SQLCipher), Axum embedded sync server, tauri-plugin-stronghold.
- **Shared packages:** TypeScript, Zod, Drizzle ORM, Vitest, shared design tokens.
- **Tooling:** pnpm workspaces, TypeScript, Git.

## Repository Layout

```text
apps/
  mobile/                 Expo mobile app
  desktop/                Tauri desktop app and Rust sync server
packages/
  shared-schema/          Shared SQLite schema, migrations, and currency helpers
  sync-core/              HLC delta sync, conflict handling, and media transfer helpers
  validation/             Shared Zod validation schemas and pairing helpers
  ui-tokens/              Shared colors, spacing, copy, and design tokens
docs/
  initial_plan.md         Original architecture research report
  remaining_work_plan.md  Open work for the current codebase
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

The Android development build is one debug APK. It connects to Metro over USB, the local network, or Tailscale. Pick the link you want when Metro starts:

```bash
pnpm dev:android                 # build the APK, install over USB if connected, then start Metro (USB when attached, else LAN)
pnpm dev:android usb             # force the USB link
pnpm dev:android lan             # force the local network (Wi-Fi)
pnpm dev:android tailscale       # force Tailscale
```

To start Metro only, after the app is installed:

```bash
pnpm --filter @pita/mobile start:usb        # USB link (adb reverse tcp:8081 tcp:8081, connects to localhost)
pnpm --filter @pita/mobile start:lan        # local network (Wi-Fi)
pnpm --filter @pita/mobile start:tailscale  # Tailscale
```

For the plain local network link:

```bash
pnpm --filter @pita/mobile start:lan
```

For Tailscale, the script sets `REACT_NATIVE_PACKAGER_HOSTNAME` to the machine's Tailscale IPv4 address (for example `100.x.x.x`) and keeps Metro listening on all interfaces. To use a specific address or hostname, run:

```bash
pnpm --filter @pita/mobile start:wireless -- 192.168.1.50
```

`start` is an alias for `start:lan`. In every mode, Expo starts Metro in development-build mode (`--dev-client`) and listens on port `8081`.

To connect a physical phone:

1. Build and install the development build once: `pnpm development:android` for Android (local Gradle debug build), or `pnpm --filter @pita/mobile ios` on macOS for iOS. `pnpm development:android` installs the APK when a phone is connected over USB (or pass `x86_64` to build for an emulator). Rebuild the app after `expo-dev-client` is added or changed.
2. Choose one link: connect the phone over USB with USB debugging on (`adb reverse` forwards port 8081, so the phone uses `http://localhost:8081`), put the phone on the same Wi-Fi network, or connect both devices to Tailscale.
3. Start Metro with `start:usb`, `start:lan`, or `start:tailscale`, or run `pnpm dev:android <mode>` to build, install, and start Metro in one step.
4. Open the development build on the phone. Enter the URL shown by Expo or the script (`http://localhost:8081` over USB, `http://<ip>:8081` over LAN or Tailscale), or scan the QR code.

If the phone cannot connect, allow TCP port `8081` through the host firewall (for example `ufw allow 8081/tcp`, or allow it on the `tailscale0` interface).

Build and run the native Android app:

```bash
pnpm --filter @pita/mobile android
```

Build and run the native iOS app:

```bash
pnpm --filter @pita/mobile ios
```

Mobile navigation has five slots: **Overview**, **Ledger**, a center **Add transaction** button, **Accounts**, and **Plan**. Plan contains **Budgets** and **Bills**. Settings open from the header gear button.

### Desktop

Run the Tauri desktop app in development:

```bash
pnpm --filter @pita/desktop tauri dev
```

Build a desktop release:

```bash
pnpm release:desktop
```

Desktop navigation has **Overview**, **Ledger**, **Accounts**, and **Plan**, with **Settings** and sync status in the header.

## Sync Setup

Pita works without any external server by default.

- **Local only (default):** All data stays on the device. No network sync runs.
- **Desktop sync:** The desktop app runs an embedded sync server on port `47821`. Open **Settings > Sync** on desktop and start the listener. The desktop shows a QR code, the pairing details, and the available network addresses.
- **Pair a phone:** On mobile, open **Settings > Sync**, choose **Desktop sync**, and scan the desktop QR code or enter the desktop URL and the pairing code.

The desktop app binds to `PITA_TAILSCALE_BIND`, or to all interfaces on port `47821` when it is unset. For Tailscale, set it to your Tailscale address, for example `100.x.x.x:47821`.

### Environment Variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `PITA_TAILSCALE_BIND` | Desktop | Address and port for the embedded sync server. Default: `0.0.0.0:47821`. |
| `PITA_SYNC_SECRET` | Desktop | Optional pairing secret. Must be 16 to 256 printable characters with no spaces. A secret is generated and stored if unset. |
| `PITA_DB_KEY_HEX` | Desktop | Optional 64-character hex key for the encrypted database. A key is generated in the Stronghold vault if unset. |
| `PITA_VAULT_PASSWORD` | Desktop | Optional password for the Stronghold vault. A development default is used when unset. |
| `TAURI_DEV_HOST` | Desktop | Optional host for Vite development. |
| `REACT_NATIVE_PACKAGER_HOSTNAME` | Mobile | Optional hostname or IP that Metro puts in dev server URLs. Set by `start:tailscale` and `start:wireless`. |

Do not commit `.env` files or secrets.

## Scripts

| Command | Description |
| --- | --- |
| `pnpm typecheck` | Run TypeScript checks across all workspaces. |
| `pnpm test` | Run unit tests in workspaces that define them. |
| `pnpm build` | Run available workspace builds, including the desktop frontend. |
| `pnpm development:android` | Build a local Android development client (debug APK). |
| `pnpm dev:android` | Build and install the Android dev build, then start Metro (`usb`, `lan`, or `tailscale`; default picks USB when attached, else LAN). |
| `pnpm --filter @pita/mobile serve:apk` | Serve the debug APK over HTTP (port `8090`) so a phone browser can download it. |
| `pnpm release:desktop` | Build the desktop app with Tauri. |
| `pnpm release:android:apk` | Build a local Android release APK. |
| `pnpm release:android:aab` | Build a local Android release AAB. |
| `pnpm audit:signatures` | Verify package signatures. |

## Development Checks

Before opening a pull request, run:

```bash
pnpm typecheck
pnpm test
```

Keep changes focused, avoid committing secrets or generated build files, and use clear Conventional Commit messages without AI attribution trailers.

## License

Pita is released under the [MIT License](LICENSE). Copyright (c) 2026 Aljayz.
