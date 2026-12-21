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
- **Android Studio and the Android SDK**, plus **JDK 17** for Android Gradle builds, or **Xcode** for native iOS builds.

SQLCipher and camera features need a native development build. Do not use Expo Go. There are no cloud builds: each developer builds their own development build on their machine.

## Getting Started

Install dependencies from the repository root:

```bash
pnpm install
```

### Mobile

Each developer builds their own Android development build locally. A new developer needs no EAS account and no cloud build. The build script does the work.

#### First-time setup

1. Install Node.js 22.13.0 or newer, pnpm 12.30.1 or newer, Android Studio with the Android SDK (Platform-Tools and an Android 36 SDK Platform), and JDK 17.
2. Run `pnpm install` from the repository root.
3. Make sure the Android SDK is where the script expects it. The script uses `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then `~/Android/Sdk`. If your Java version is older than 17, set `JAVA_HOME` to your JDK 17 folder. The script also checks `~/.local/toolchain/jdk17` and `~/.local/opt/jdk-17*`.
4. Connect your phone over USB and turn on USB debugging, or connect the phone to the same Wi-Fi network or Tailscale.

#### Build your development build and start Metro

From the repository root, run one command:

```bash
pnpm dev:android
```

This command does three things:

1. Builds your own debug APK at `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`. The `android/` folder is generated and not committed, so the script runs `expo prebuild` on the first build.
2. Installs the APK on a phone connected over USB with `adb install -r`, if one is attached.
3. Starts Metro with the dev-client mode.

Pick the connection link with an argument:

```bash
pnpm dev:android                 # USB when a phone is attached, else local network
pnpm dev:android usb             # USB link
pnpm dev:android lan             # local network (Wi-Fi)
pnpm dev:android tailscale       # Tailscale
```

The same debug APK works over all three links, so build it once. To build for an emulator, run `pnpm dev:android lan x86_64`.

#### Install the APK on a phone without USB

Start the APK download server:

```bash
pnpm --filter @pita/mobile serve:apk
```

It prints local network and Tailscale links and a QR code for the APK. Scan the QR code with the phone, or open the link in the phone browser, to download `app-debug.apk`. Then open the file on the phone to install it. The QR code needs the Python `qrcode` package; without it, the server still runs with no QR code. The server uses port `8090` and listens on all interfaces, so allow TCP port `8090` in the host firewall if the phone cannot connect.

#### Connect the phone to Metro

1. Install your development build on the phone, as shown above.
2. Start Metro with `pnpm dev:android <mode>`, or start Metro only in a mode:

   ```bash
   pnpm --filter @pita/mobile start:usb        # USB link (adb reverse tcp:8081 tcp:8081, connects to localhost)
   pnpm --filter @pita/mobile start:lan        # local network (Wi-Fi)
   pnpm --filter @pita/mobile start:tailscale  # Tailscale
   ```

3. Open the **Pita** development build on the phone. Do not use Expo Go. Enter the URL shown by Expo or the script (`http://localhost:8081` over USB, `http://<ip>:8081` over LAN or Tailscale), or scan the QR code in the development build.

For Tailscale, the script sets `REACT_NATIVE_PACKAGER_HOSTNAME` to the machine's Tailscale IPv4 address (for example `100.x.x.x`) and keeps Metro listening on all interfaces. To use a specific address or hostname, run:

```bash
pnpm --filter @pita/mobile start:wireless -- 192.168.1.50
```

`start` is an alias for `start:lan`. In every mode, Expo starts Metro in development-build mode (`--dev-client`) and listens on port `8081`.

If the phone cannot connect, allow TCP port `8081` through the host firewall (for example `ufw allow 8081/tcp`, or allow it on the `tailscale0` interface).

Rebuild the development build with `pnpm development:android` after `expo-dev-client` or a native dependency changes. If `app.json` or a config plugin changes, run `pnpm --filter @pita/mobile exec expo prebuild --platform android --clean` first.

Other native commands:

```bash
pnpm --filter @pita/mobile android   # build and run the native Android app
pnpm --filter @pita/mobile ios       # build and run the native iOS app (macOS only)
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
