# Pita Remaining Work Plan

This plan lists the open gaps against `main` (`ce255c1`).

Complete in code: core ledger, accounts, categories, themes, mobile budgets, bills, and transfers, the Plan and Accounts navigation on mobile and desktop, and desktop P2P sync with QR pairing.

The optional Supabase cloud relay was added in PR #21 and removed in PR #23. Pita is now local-only or direct desktop sync over LAN or Tailscale. There is no cloud sync work left.

Each phase ends with a clear check before the next phase starts.

## Phase 1: Receipt scanning, itemized attachment, and notifications

### Tasks

- Replace the single camera photo flow with `CameraView.scanDocumentAsync` for multi-page receipts. Add image picker support for existing photos.
- Normalize receipts with `expo-image-manipulator`: max width 1600 px, WebP at 0.8 quality. Resize raster logos to max 512×512 and keep SVG files unchanged.
- Compute SHA-256 with `File.digest()` or the existing native digest. Keep deduplication in the CAS.
- Store and display multiple `transaction_receipts` pages per transaction. Add native preview with `File.preview()` / `File.canPreview()`. Add delete and page order.
- Show all receipt pages on desktop and allow adding and removing pages.
- Add `expo-notifications` for bill reminders. Use `delivery: "alarmClock"` on Android and `threadIdentifier: "recurring-bills"` on iOS.
- Schedule reminders from bill `remind_days_before` and `remind_time_hhmm`. Reschedule on bill changes and clear reminders when paid or paused. Add a permission flow.
- Add quantity, unit label, unit price, and per-item category to the mobile and desktop itemized editor. Show the difference between item totals and transaction amount.

### Done when

- A user can scan several receipt pages in airplane mode, restart the app, and still open them.
- Receipts use WebP compression and SHA-256 deduplication.
- Bill reminders fire at the chosen time on Android and iOS.
- Paid or paused bills do not send reminders.
- Item totals and transaction amounts match or show a clear difference.

## Phase 2: Backup, export, hardening, and release checks

### Tasks

- Add encrypted backup export and restore on mobile and desktop. Include the database, media files, and metadata in one archive. Encrypt it with a passphrase-derived key.
- Add CSV and JSON export for accounts, transactions, budgets, and bills.
- Add restore validation: schema version check, migrations, and safe rollback on failure.
- Add the "System Clock Mismatch" warning when an HLC drift error occurs.
- Add desktop essentials from the plan: single-instance lock, optional autostart, Cmd/Ctrl+K command bar, and split-pane receipt viewer.
- Profile large ledgers. Add synthetic data for 50,000 rows and measure ledger and budget queries. Add indexes where needed. Target under 100 ms.
- Run release checks: minified Android R8 APK cold launch, iOS release cold launch, clock-skew simulation, backup restore on a clean install, and `pnpm audit:signatures` in CI.
- Add mobile and desktop smoke tests for backup restore, Mark Paid, receipt media, and desktop sync.

### Done when

- A backup made on one device restores on a clean install with data and media intact.
- A wrong passphrase or damaged archive fails safely and changes nothing.
- Ledger and budget queries stay under 100 ms on 50,000 rows.
- Release builds start without crashes, and all checks pass in CI.
