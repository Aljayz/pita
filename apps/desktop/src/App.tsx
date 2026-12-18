import { formatMinor } from "@pita/shared-schema/currency";
import { designTokens, logoFallbackFor } from "@pita/ui-tokens";

const fallback = logoFallbackFor("pita", "Pita");

export default function App() {
  return (
    <main className="min-h-screen bg-canvas px-8 py-10 text-ink">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <header className="flex items-center gap-3">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-xl text-lg font-semibold"
            style={{ backgroundColor: fallback.backgroundColor, color: fallback.textColor }}
          >
            {fallback.initials}
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Pita</h1>
            <p className="text-sm text-muted">
              {designTokens.name} · offline-first budget tracker
            </p>
          </div>
        </header>

        <section className="rounded-xl border border-line bg-surface p-6">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">
            Net balance
          </p>
          <p className="mt-1 text-3xl font-semibold text-ink">{formatMinor(0, "PHP")}</p>
          <p className="mt-2 text-sm text-muted">
            Local-only mode. Your data stays encrypted on this device.
          </p>
        </section>

        <section className="rounded-xl bg-accent-soft p-6">
          <h2 className="text-base font-semibold text-ink">Phase 1 ready</h2>
          <p className="mt-1 text-sm text-muted">
            Encrypted storage, shared schema and sync foundations are wired up.
            Add accounts and transactions in the next phase.
          </p>
        </section>
      </div>
    </main>
  );
}
