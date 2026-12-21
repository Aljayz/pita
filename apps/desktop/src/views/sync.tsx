import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CircleAlert,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LogOut,
  Play,
  QrCode,
  RefreshCw,
  RotateCw,
  Server,
  ShieldCheck,
  Smartphone,
  Square,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { CLOUD_SETUP_SQL } from "@pita/sync-core";
import { buildCloudQr, buildPairingQr } from "@pita/validation";
import { copy, plainError } from "@pita/ui-tokens";
import {
  cloudDisconnect,
  cloudSaveCredentials,
  cloudSetPassphrase,
  cloudSignIn,
  cloudSignOut,
  cloudSignUp,
  cloudStatus,
  cloudSyncNow,
  listSyncPeers,
  revealPairingSecret,
  rotatePairingSecret,
  setPairingSecret,
  startSyncListener,
  stopSyncListener,
  syncStatus,
  type CloudStatus,
  type CloudSyncSummary,
  type PeerActivityView,
  type SyncEndpoint,
  type SyncStatus,
} from "../api";
import type { SyncActivity } from "../App";
import {
  Button,
  cx,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  Pill,
  Select,
} from "../components/primitives";
import { formatTime } from "../format";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the textarea fallback.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(area);
    return copied;
  } catch {
    return false;
  }
}

const STATUS_TONE: Record<string, "positive" | "warning" | "negative" | "neutral"> = {
  running: "positive",
  starting: "warning",
  stopped: "neutral",
  error: "negative",
};

function hostFromAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const separator = trimmed.lastIndexOf(":");
  return separator > 0 ? trimmed.slice(0, separator) : trimmed;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.");
}

function isWildcardHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return normalized === "" || normalized === "0.0.0.0" || normalized === "::" || normalized === "[::]";
}

export function SyncView({
  notify,
  lastActivity,
  syncRevision = 0,
}: {
  notify: (kind: "ok" | "error", message: string) => void;
  lastActivity?: SyncActivity | null;
  syncRevision?: number;
}) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [peers, setPeers] = useState<PeerActivityView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [bindInput, setBindInput] = useState("");
  const bindDirtyRef = useRef(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [customSecret, setCustomSecret] = useState("");
  const [showCustomSecret, setShowCustomSecret] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);

  const [showQr, setShowQr] = useState(false);
  const [qrSecret, setQrSecret] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [selectedEndpointUrl, setSelectedEndpointUrl] = useState("");

  const refresh = useCallback(async (includeBindDefault: boolean) => {
    try {
      const [nextStatus, nextPeers] = await Promise.all([syncStatus(), listSyncPeers()]);
      setStatus(nextStatus);
      setPeers(nextPeers);
      if (includeBindDefault && !bindDirtyRef.current) {
        setBindInput(nextStatus.suggestedBind);
      }
      setError(null);
    } catch (refreshError) {
      setError(plainError(refreshError, "Could not load sync settings. Try again."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => {
      void refresh(false);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [refresh, syncRevision]);

  const listener = status?.listener ?? null;
  const running = Boolean(listener?.running);
  const listenerTone = STATUS_TONE[listener?.status ?? "stopped"] ?? "neutral";
  const listenerLabel =
    listener?.status === "running"
      ? "On"
      : listener?.status === "starting"
        ? "Starting…"
        : listener?.status === "error"
          ? "Needs attention"
          : "Off";

  const visibleSecret = rotatedSecret ?? revealedSecret;
  const endpointOptions: SyncEndpoint[] = running
    ? status?.endpoints && status.endpoints.length > 0
      ? status.endpoints
      : listener?.boundAddr && !isWildcardHost(hostFromAddress(listener.boundAddr))
        ? [
            {
              label: isLoopbackHost(hostFromAddress(listener.boundAddr))
                ? "This computer only"
                : "Current connection",
              url: `http://${listener.boundAddr}`,
              kind: "custom",
            },
          ]
        : []
    : [];
  const activeEndpoint =
    endpointOptions.find((endpoint) => endpoint.url === selectedEndpointUrl) ??
    endpointOptions[0] ??
    null;
  const loopbackBind = running && isLoopbackHost(hostFromAddress(listener?.boundAddr ?? listener?.bind ?? ""));
  const manualEndpointUrl =
    activeEndpoint?.url ??
    (listener?.boundAddr ? `http://${listener.boundAddr}` : "http://<desktop-tailscale-ip>:47821");
  const activeEndpointPort = activeEndpoint?.url.match(/:(\d+)\/?$/)?.[1] ?? "47821";

  useEffect(() => {
    if (showQr && !running) {
      setShowQr(false);
      setQrSecret(null);
    }
  }, [running, showQr]);

  const handleToggleListener = async () => {
    if (actionBusy) return;
    setError(null);
    if (running) {
      setActionBusy("listener");
      try {
        await stopSyncListener();
        setShowQr(false);
        setQrSecret(null);
        notify("ok", "Sync turned off.");
        await refresh(false);
      } catch (stopError) {
        setError(plainError(stopError, "Could not turn sync off. Try again."));
      } finally {
        setActionBusy(null);
      }
      return;
    }
    const bind = bindInput.trim();
    if (!bind) {
      setError("Enter a network address, for example 0.0.0.0:47821.");
      return;
    }
    setActionBusy("listener");
    try {
      await startSyncListener(bind);
      notify("ok", "Sync is starting.");
      await refresh(false);
    } catch (startError) {
      setError(plainError(startError, "Sync could not start. Check the network address and try again."));
    } finally {
      setActionBusy(null);
    }
  };

  const handleReveal = async () => {
    if (revealedSecret) {
      setRevealedSecret(null);
      return;
    }
    setSecretError(null);
    try {
      setRevealedSecret(await revealPairingSecret());
      setRotatedSecret(null);
    } catch (revealError) {
      setSecretError(plainError(revealError, "Could not show the pairing code. Try again."));
    }
  };

  const handleCopy = async (text: string) => {
    const copied = await copyText(text);
    if (copied) notify("ok", "Pairing code copied.");
    else notify("error", "Could not copy automatically. Select the pairing code and copy it manually.");
  };

  const handleRotate = async () => {
    if (actionBusy) return;
    if (
      !window.confirm(
        "Create a new pairing code? Phones paired with the old code must enter the new one.",
      )
    ) {
      return;
    }
    setActionBusy("rotate");
    setSecretError(null);
    try {
      const nextSecret = await rotatePairingSecret();
      setRotatedSecret(nextSecret);
      setRevealedSecret(null);
      if (showQr) setQrSecret(nextSecret);
      notify("ok", "New pairing code created. Copy it now.");
      await refresh(false);
    } catch (rotateError) {
      setSecretError(plainError(rotateError, "Could not create a new pairing code. Try again."));
    } finally {
      setActionBusy(null);
    }
  };

  const handleSaveCustomSecret = async () => {
    if (actionBusy) return;
    const secret = customSecret.trim();
    setSecretError(null);
    if (secret.length < 16) {
      setSecretError("Pairing code must be at least 16 characters.");
      return;
    }
    if (/\s/.test(secret)) {
      setSecretError("Pairing code cannot contain spaces.");
      return;
    }
    setActionBusy("save-secret");
    try {
      await setPairingSecret(secret);
      setCustomSecret("");
      setRevealedSecret(null);
      setRotatedSecret(null);
      if (showQr) setQrSecret(secret);
      notify("ok", "Pairing code saved.");
      await refresh(false);
    } catch (saveError) {
      setSecretError(plainError(saveError, "Could not save the pairing code. Try again."));
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleQr = async () => {
    setQrError(null);
    if (showQr) {
      setShowQr(false);
      setQrSecret(null);
      return;
    }
    if (!running) {
      setQrError("Turn on sync before showing a pairing QR code.");
      return;
    }
    if (!activeEndpoint) {
      setQrError(
        "No reachable network address is available. In Advanced, set the network address to 0.0.0.0:47821 or your Tailscale address, then turn sync on again.",
      );
      return;
    }
    try {
      const secret = visibleSecret ?? (await revealPairingSecret());
      setQrSecret(secret);
      setShowQr(true);
    } catch (qrRevealError) {
      setQrError(plainError(qrRevealError, "Could not show the pairing QR code. Try again."));
    }
  };

  let qrPayload: string | null = null;
  let qrBuildError: string | null = null;
  if (showQr && qrSecret && activeEndpoint) {
    try {
      qrPayload = buildPairingQr({
        endpoint: activeEndpoint.url,
        secret: qrSecret,
        deviceId: status?.deviceId ?? null,
      });
    } catch (qrError) {
      qrBuildError = plainError(qrError, "Could not create the pairing QR code. Copy the pairing code instead.");
    }
  }

  const maskedSecret = status?.pairingSecretMasked ?? "Not set yet";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Sync</h1>
            <Pill tone={listenerTone}>{listenerLabel}</Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Connect your phone to this computer and keep both in step.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void refresh(true)}
          loading={loading && !status}
        >
          <RefreshCw size={13} />
          Refresh
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8">
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-[11px] text-muted">
          <span className="inline-flex items-center gap-2 text-ink">
            <span
              className={cx(
                "h-2 w-2 rounded-full",
                !running
                  ? "bg-muted/40"
                  : listener?.status === "starting"
                    ? "animate-pulse bg-warning"
                    : "bg-positive",
              )}
            />
            {running
              ? peers.length > 0
                ? `${peers.length} paired ${peers.length === 1 ? "phone" : "phones"} connected`
                : "Listening for paired phones"
              : "Sync is off"}
          </span>
          {lastActivity ? (
            <span>
              Last sync {formatTime(lastActivity.receivedAt)} ·{" "}
              {copy.changes.count(lastActivity.acceptedChanges)}
              {lastActivity.conflictsResolved > 0
                ? ` · ${copy.changes.mergedConflicts(lastActivity.conflictsResolved)}`
                : ""}
            </span>
          ) : (
            <span>No changes received from a phone yet</span>
          )}
          {running ? (
            <span className="ml-auto inline-flex items-center gap-1.5">
              <LoaderCircle size={11} className="animate-spin" />
              Updates every 2 seconds
            </span>
          ) : null}
        </div>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        <div className="mt-0 grid grid-cols-12 gap-4">
          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-7">
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <Server size={15} className="text-accent" />
                <h2 className="text-sm font-semibold tracking-tight text-ink">
                  Phone connection
                </h2>
              </div>
              <Pill tone={listenerTone}>{listenerLabel}</Pill>
            </header>
            <div className="flex flex-col gap-4 p-4">
              <p className="text-xs leading-5 text-muted">
                Keep sync on so your paired phone can send and receive changes. Your phone
                must be on the same Wi-Fi or Tailscale network as this computer.
              </p>
              {listener?.error ? (
                <div className="flex items-start gap-2 rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative">
                  <CircleAlert size={14} className="mt-0.5 shrink-0" />
                  <span className="selectable">
                    {plainError(
                      listener.error,
                      "Sync could not start. Check the network address in Advanced and try again.",
                    )}
                  </span>
                </div>
              ) : null}
              <Button
                variant={running ? "danger" : "primary"}
                onClick={() => void handleToggleListener()}
                loading={actionBusy === "listener"}
                disabled={actionBusy !== null && actionBusy !== "listener"}
                className="self-start"
              >
                {running ? <Square size={13} /> : <Play size={13} />}
                {running ? "Turn off sync" : "Turn on sync"}
              </Button>
            </div>
          </section>

          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-5">
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <KeyRound size={15} className="text-accent" />
                <h2 className="text-sm font-semibold tracking-tight text-ink">
                  {copy.sync.pairingCode}
                </h2>
              </div>
              {status?.pairingSecretManagedByEnv ? (
                <Pill tone="warning">Set by app settings</Pill>
              ) : (
                <Pill tone="neutral">Saved on this desktop</Pill>
              )}
            </header>
            <div className="flex flex-col gap-3 p-4">
              {status?.pairingSecretManagedByEnv ? (
                <div className="rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-[11px] leading-4 text-warning">
                  A custom pairing code is set in the app environment. It replaces the saved
                  code each time the app starts.
                </div>
              ) : null}

              <div className="rounded-lg border border-line bg-surface-muted/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                    {rotatedSecret ? "New pairing code · shown once" : "Current pairing code"}
                  </span>
                  {rotatedSecret ? <Pill tone="positive">New</Pill> : null}
                </div>
                <div className="mt-2 break-all font-mono text-sm text-ink" aria-live="polite">
                  {visibleSecret ? visibleSecret : maskedSecret}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleReveal()}
                    disabled={Boolean(rotatedSecret)}
                  >
                    {revealedSecret ? <EyeOff size={13} /> : <Eye size={13} />}
                    {revealedSecret ? "Hide" : "Show"}
                  </Button>
                  {visibleSecret ? (
                    <Button size="sm" variant="secondary" onClick={() => void handleCopy(visibleSecret)}>
                      <Copy size={13} />
                      Copy code
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleRotate()}
                    loading={actionBusy === "rotate"}
                  >
                    <RotateCw size={13} />
                    New code
                  </Button>
                </div>
                {rotatedSecret ? (
                  <p className="mt-2 text-[11px] leading-4 text-positive">
                    Copy this code now. It is not shown again. Update the pairing code on your
                    phone before the next sync.
                  </p>
                ) : null}
              </div>

              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSaveCustomSecret();
                }}
              >
                <Field
                  label="Set a custom pairing code"
                  hint="16+ characters, no spaces."
                  className="min-w-[200px] flex-1"
                >
                  <div className="flex items-center gap-1">
                    <Input
                      type={showCustomSecret ? "text" : "password"}
                      value={customSecret}
                      onChange={(event) => setCustomSecret(event.target.value)}
                      placeholder="At least 16 characters"
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      aria-label="Custom pairing code"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCustomSecret((current) => !current)}
                      className="rounded-lg p-2 text-muted transition-colors hover:bg-surface-muted hover:text-ink"
                      aria-label={showCustomSecret ? "Hide custom pairing code" : "Show custom pairing code"}
                    >
                      {showCustomSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </Field>
                <Button
                  type="submit"
                  variant="secondary"
                  loading={actionBusy === "save-secret"}
                  disabled={!customSecret.trim()}
                  className="mb-[22px]"
                >
                  Save code
                </Button>
              </form>

              {secretError ? (
                <div className="flex items-start gap-2 rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative">
                  <CircleAlert size={14} className="mt-0.5 shrink-0" />
                  <span className="selectable">{secretError}</span>
                </div>
              ) : null}
            </div>
          </section>
        </div>

        <CloudSyncCard notify={notify} onSynced={() => void refresh(false)} />

        <div className="mt-4 grid grid-cols-12 gap-4">
          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-4">
            <header className="flex items-center gap-2 border-b border-line px-4 py-3">
              <Smartphone size={15} className="text-accent" />
              <h2 className="text-sm font-semibold tracking-tight text-ink">Pair a phone</h2>
            </header>
            <div className="flex flex-col gap-4 p-4">
              <ol className="flex list-none flex-col gap-3 text-xs leading-5 text-muted">
                <li className="flex gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-accent">
                    1
                  </span>
                  <span>
                    Keep sync on, and keep this computer on Tailscale or the same Wi-Fi as
                    your phone.
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-accent">
                    2
                  </span>
                  <span>
                    On your phone, open <span className="font-medium text-ink">Sync</span>, choose{" "}
                    <span className="font-medium text-ink">Desktop sync</span>, then tap{" "}
                    <span className="font-medium text-ink">Scan desktop QR code</span>.
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-accent">
                    3
                  </span>
                  <span>
                    Point the camera at the code below. Your phone saves the address and
                    pairing code, then checks the connection.
                  </span>
                </li>
              </ol>

              {loopbackBind ? (
                <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-soft px-3 py-2.5 text-[11px] leading-4 text-warning">
                  <CircleAlert size={13} className="mt-0.5 shrink-0" />
                  <span>
                    This computer is only reachable on itself, so a phone cannot connect. In
                    Advanced, change the network address to{" "}
                    <code className="font-mono">0.0.0.0:47821</code> or your Tailscale address,
                    then turn sync on again.
                  </span>
                </div>
              ) : null}

              <Button
                variant={showQr ? "secondary" : "primary"}
                onClick={() => void handleToggleQr()}
                disabled={!running && !showQr}
                className="w-full"
              >
                <QrCode size={14} />
                {showQr ? "Hide pairing QR code" : "Show pairing QR code"}
              </Button>

              {qrError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative"
                >
                  <CircleAlert size={14} className="mt-0.5 shrink-0" />
                  <span className="selectable">{qrError}</span>
                </div>
              ) : null}

              {showQr && qrPayload && activeEndpoint ? (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-line bg-canvas p-4">
                  {endpointOptions.length > 1 ? (
                    <label className="flex w-full flex-col gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                        Address for your phone
                      </span>
                      <Select
                        value={activeEndpoint.url}
                        onChange={(event) => setSelectedEndpointUrl(event.target.value)}
                        className="font-mono text-xs"
                        aria-label="Phone connection address"
                      >
                        {endpointOptions.map((endpoint) => (
                          <option key={endpoint.url} value={endpoint.url}>
                            {endpoint.label} · {endpoint.url}
                          </option>
                        ))}
                      </Select>
                    </label>
                  ) : null}
                  <div className="rounded-xl border border-line bg-white p-3 shadow-sm">
                    <QRCodeSVG
                      value={qrPayload}
                      size={184}
                      level="M"
                      marginSize={2}
                      fgColor="#14251D"
                      bgColor="#FFFFFF"
                      title="Pita desktop pairing QR code"
                    />
                  </div>
                  <div className="w-full text-center">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                      {activeEndpoint.label}
                    </div>
                    <code className="mt-1 block break-all text-xs text-ink">
                      {activeEndpoint.url}
                    </code>
                    <div className="mt-1 text-[10px] text-muted">
                      Use this address on your phone.
                    </div>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[11px] leading-4 text-muted">
                    <ShieldCheck size={13} className="mt-0.5 shrink-0 text-accent" />
                    <span>
                      This code contains your pairing code. Show it only while scanning on your
                      own phone.
                    </span>
                  </div>
                </div>
              ) : null}

              {qrBuildError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative"
                >
                  {qrBuildError}
                </div>
              ) : null}

              {!showQr ? (
                <p className="text-[11px] leading-4 text-muted">
                  Or enter this address and the pairing code above on your phone:{" "}
                  <code className="break-all rounded bg-surface-muted px-1 py-0.5 font-mono text-[11px] text-ink">
                    {manualEndpointUrl}
                  </code>
                </p>
              ) : null}
            </div>
          </section>

          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-8">
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <Smartphone size={15} className="text-accent" />
                <h2 className="text-sm font-semibold tracking-tight text-ink">
                  Connected phones
                </h2>
                <Pill tone={peers.length > 0 ? "accent" : "neutral"}>{peers.length}</Pill>
              </div>
              <span className="text-[11px] text-muted">Updates every 2 seconds</span>
            </header>
            {peers.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Smartphone size={20} />}
                  title="No phones connected yet"
                  body="When you pair a phone, it shows here with its last connection time."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[560px]">
                  <div className="grid grid-cols-[minmax(0,1.5fr)_120px_minmax(0,1fr)_90px] gap-3 border-b border-line bg-surface-muted/50 px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted">
                    <span>Phone</span>
                    <span>Last seen</span>
                    <span>Last address</span>
                    <span className="text-right">Requests</span>
                  </div>
                  <ul className="divide-y divide-line">
                    {peers.map((peer) => (
                      <li
                        key={peer.deviceId}
                        className="grid grid-cols-[minmax(0,1.5fr)_120px_minmax(0,1fr)_90px] items-center gap-3 px-4 py-2.5 text-xs"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-positive" />
                          <span className="truncate font-mono text-ink" title={peer.deviceId}>
                            {peer.deviceId}
                          </span>
                        </span>
                        <span className="text-muted" title={formatTime(peer.lastSeenAt)}>
                          {formatTime(peer.lastSeenAt)}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted" title={peer.lastEndpoint}>
                          {peer.lastEndpoint || "—"}
                        </span>
                        <span className="amount-value text-right font-semibold text-ink">
                          {peer.requestCount}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 px-1 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-positive" />
            Only changed fields are synced
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-positive" />
            Receipt photos are checked before sync
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-positive" />
            Only paired phones can connect
          </span>
        </div>

        <details className="mt-4 rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
          <summary className="cursor-pointer text-sm font-semibold text-ink">
            {copy.advanced.title}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            <div className="grid gap-3 rounded-lg border border-line bg-surface-muted/40 p-3 sm:grid-cols-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                  Desktop device ID
                </div>
                <div className="mt-1 truncate font-mono text-xs text-ink" title={status?.deviceId}>
                  {status?.deviceId ?? "Loading…"}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                  Listening address
                </div>
                <div className="mt-1 truncate font-mono text-xs text-ink">
                  {listener?.boundAddr ?? "Not listening"}
                </div>
              </div>
            </div>

            <Field
              label="Bind address (host:port)"
              hint="Use 0.0.0.0:47821 to listen on Tailscale and local Wi-Fi, or bind a specific Tailscale/LAN IP."
              className="max-w-md"
            >
              <Input
                value={bindInput}
                onChange={(event) => {
                  bindDirtyRef.current = true;
                  setBindInput(event.target.value);
                }}
                disabled={running}
                placeholder="0.0.0.0:47821"
                className="font-mono"
                aria-label="Listener bind address"
              />
            </Field>

            <p className="leading-4">
              The listener auto-starts on launch using{" "}
              <code className="font-mono">PITA_TAILSCALE_BIND</code> (default{" "}
              <code className="font-mono">0.0.0.0:47821</code>). Every sync route except{" "}
              <code className="font-mono">/v1/health</code> requires an HMAC-SHA256 signature
              with the pairing secret. Media uploads are verified against their SHA-256 digest.
            </p>
            <p className="leading-4">{copy.advanced.transport}</p>
            <p className="leading-4">
              Pairing QR: v1 payload · HMAC-SHA256 · port {activeEndpointPort} · pairing secret
              stored in{" "}
              {status?.pairingSecretManagedByEnv
                ? "PITA_SYNC_SECRET environment variable"
                : "Stronghold vault"}
              .
            </p>
            {listener?.error ? (
              <p className="selectable break-words font-mono text-[11px] text-negative">
                Listener error: {listener.error}
              </p>
            ) : null}
          </div>
        </details>
      </div>
    </div>
  );
}

function CloudSyncCard({
  notify,
  onSynced,
}: {
  notify: (kind: "ok" | "error", message: string) => void;
  onSynced: () => void;
}) {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [summary, setSummary] = useState<CloudSyncSummary | null>(null);
  const [projectUrl, setProjectUrl] = useState("");
  const [publishableKey, setPublishableKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [cloudQr, setCloudQr] = useState<string | null>(null);

  const applyStatus = useCallback((next: CloudStatus) => {
    setStatus(next);
    setProjectUrl(next.projectUrl ?? "");
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      applyStatus(await cloudStatus());
    } catch (statusError) {
      setError(plainError(statusError, "Could not read cloud sync settings."));
    }
  }, [applyStatus]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (actionError) {
      setError(plainError(actionError, "Cloud sync action failed. Try again."));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveConnection = () =>
    run("save", async () => {
      const next = await cloudSaveCredentials(projectUrl, publishableKey);
      applyStatus(next);
      setCloudQr(null);
      setMessage("Supabase project settings saved. Sign in and set an encryption passphrase next.");
    });

  const handleSavePassphrase = () =>
    run("passphrase", async () => {
      const next = await cloudSetPassphrase(passphrase);
      applyStatus(next);
      setMessage("Encryption passphrase saved. Use the same passphrase on every synced device.");
    });

  const handleSignIn = () =>
    run("signin", async () => {
      const result = await cloudSignIn(email, password);
      setPassword("");
      setMessage(result.message);
      await loadStatus();
      onSynced();
    });

  const handleSignUp = () =>
    run("signup", async () => {
      const result = await cloudSignUp(email, password);
      setPassword("");
      setMessage(result.message);
      await loadStatus();
    });

  const handleSignOut = () =>
    run("signout", async () => {
      applyStatus(await cloudSignOut());
      setMessage("Signed out of Supabase. Cloud sync is paused until you sign in again.");
    });

  const handleSyncNow = () =>
    run("sync", async () => {
      const result = await cloudSyncNow();
      setSummary(result);
      setMessage("Cloud sync finished.");
      notify(
        "ok",
        `Cloud sync finished: ${result.pullReceived} received, ${result.pushedChanges} sent.`,
      );
      onSynced();
    });

  const handleDisconnect = () => {
    if (!window.confirm("Disconnect Supabase cloud sync on this desktop?")) return;
    void run("disconnect", async () => {
      applyStatus(await cloudDisconnect());
      setSummary(null);
      setEmail("");
      setPassword("");
      setPassphrase("");
      setPublishableKey("");
      setCloudQr(null);
      setMessage("Cloud sync disconnected. Local data was not changed.");
    });
  };

  const handleShowCloudQr = () => {
    setError(null);
    setCloudQr(null);
    void run("qr", async () => {
      const saved = await cloudSaveCredentials(projectUrl, publishableKey);
      applyStatus(saved);
      const next = await cloudSetPassphrase(passphrase);
      applyStatus(next);
      const payload = buildCloudQr({
        projectUrl: next.projectUrl ?? saved.projectUrl ?? projectUrl,
        publishableKey: publishableKey.trim(),
        passphrase,
      });
      setCloudQr(payload);
      setMessage("Supabase project settings and encryption passphrase saved; cloud pairing QR ready.");
    });
  };

  const handleCopySetupSql = async () => {
    const copied = await copyText(CLOUD_SETUP_SQL);
    if (copied) notify("ok", "Supabase setup SQL copied.");
    else notify("error", "Could not copy the setup SQL automatically.");
  };

  const configured = Boolean(status?.projectUrl);

  return (
    <section className="mt-4 overflow-hidden rounded-xl border border-line bg-surface">
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <Cloud size={15} className="text-accent" />
          <h2 className="text-sm font-semibold tracking-tight text-ink">Cloud sync (optional)</h2>
        </div>
        <div className="flex items-center gap-2">
          {status?.e2eeEnabled ? <Pill tone="positive">Encrypted</Pill> : null}
          <Pill tone={status?.signedIn ? "positive" : "neutral"}>
            {status?.signedIn ? "Signed in" : "Not signed in"}
          </Pill>
        </div>
      </header>
      <div className="flex flex-col gap-4 p-4">
        <p className="text-xs leading-5 text-muted">
          Connect your own Supabase project as an optional encrypted relay. Use the
          publishable key that starts with <code className="font-mono">sb_publishable_</code>.
          Values and receipt photos are encrypted on this computer before upload.
        </p>

        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Supabase project URL">
            <Input
              value={projectUrl}
              onChange={(event) => setProjectUrl(event.target.value)}
              placeholder="https://your-project.supabase.co"
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-label="Supabase project URL"
            />
          </Field>
          <Field
            label="Publishable key"
            hint={
              status?.publishableKeyMasked
                ? `Saved: ${status.publishableKeyMasked}. Paste the key again to change it.`
                : "Starts with sb_publishable_."
            }
          >
            <Input
              type="password"
              value={publishableKey}
              onChange={(event) => setPublishableKey(event.target.value)}
              placeholder={status?.publishableKeyMasked ?? "sb_publishable_…"}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-label="Supabase publishable key"
            />
          </Field>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleSaveConnection()}
          loading={busy === "save"}
          disabled={!projectUrl.trim() || !publishableKey.trim()}
          className="self-start"
        >
          Save connection
        </Button>

        {configured ? (
          <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
            <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-muted/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink">Supabase account</h3>
                <span className="text-[11px] text-muted">
                  {status?.email ? status.email : status?.signedIn ? "Signed in" : "Not signed in"}
                </span>
              </div>
              <Field label="Email">
                <Input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  aria-label="Supabase email"
                />
              </Field>
              <Field label="Password">
                <Input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Supabase password"
                  autoComplete="current-password"
                  aria-label="Supabase password"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => void handleSignIn()}
                  loading={busy === "signin"}
                  disabled={!email.trim() || !password}
                >
                  Sign in
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleSignUp()}
                  loading={busy === "signup"}
                  disabled={!email.trim() || !password}
                >
                  Create account
                </Button>
                {status?.signedIn ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleSignOut()}
                    loading={busy === "signout"}
                  >
                    <LogOut size={13} />
                    Sign out
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-muted/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink">Cloud encryption</h3>
                <Pill tone={status?.e2eeEnabled ? "positive" : "warning"}>
                  {status?.e2eeEnabled ? "Passphrase saved" : "Passphrase needed"}
                </Pill>
              </div>
              <p className="text-[11px] leading-4 text-muted">
                Values and receipt photos are encrypted with AES-256-GCM before upload. Use the
                same passphrase on every device that syncs to this project.
              </p>
              <Field label="Sync passphrase">
                <Input
                  type="password"
                  value={passphrase}
                  onChange={(event) => {
                    setPassphrase(event.target.value);
                    setCloudQr(null);
                  }}
                  placeholder="12+ characters"
                  autoComplete="new-password"
                  aria-label="Cloud encryption passphrase"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleSavePassphrase()}
                  loading={busy === "passphrase"}
                  disabled={passphrase.length === 0}
                >
                  <ShieldCheck size={13} />
                  Save passphrase
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleShowCloudQr}
                  loading={busy === "qr"}
                  disabled={!projectUrl.trim() || !publishableKey.trim() || !passphrase}
                >
                  <QrCode size={13} />
                  Show cloud QR
                </Button>
              </div>
              {cloudQr ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-line bg-canvas p-3">
                  <div className="rounded-lg border border-line bg-white p-2">
                    <QRCodeSVG
                      value={cloudQr}
                      size={156}
                      level="M"
                      marginSize={2}
                      fgColor="#14251D"
                      bgColor="#FFFFFF"
                      title="Pita cloud pairing QR code"
                    />
                  </div>
                  <p className="text-center text-[11px] leading-4 text-warning">
                    This QR code contains the project URL, publishable key and sync passphrase.
                    Show it only while scanning on your own phone.
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void handleCopySetupSql()}>
            <Copy size={13} />
            Copy Supabase setup SQL
          </Button>
          <span className="text-[11px] text-muted">
            Run the copied SQL once in your Supabase project's SQL Editor.
          </span>
        </div>

        {configured ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Button
              size="sm"
              onClick={() => void handleSyncNow()}
              loading={busy === "sync"}
              disabled={!status?.signedIn || !status?.e2eeEnabled}
            >
              <RefreshCw size={13} />
              Sync with cloud now
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={handleDisconnect}
              loading={busy === "disconnect"}
            >
              Disconnect
            </Button>
            {!status?.signedIn ? (
              <span className="text-[11px] text-muted">Sign in to enable cloud sync.</span>
            ) : !status?.e2eeEnabled ? (
              <span className="text-[11px] text-muted">Save a passphrase to enable cloud sync.</span>
            ) : null}
          </div>
        ) : null}

        {summary ? (
          <div className="rounded-lg border border-line bg-surface-muted/40 px-3 py-2 text-[11px] leading-5 text-muted">
            Pulled {summary.pullReceived} changes, pushed {summary.pushedChanges} changes, uploaded{" "}
            {summary.mediaUploaded} photos, downloaded {summary.mediaDownloaded} photos
            {summary.mediaAlreadyPresent > 0 ? `, ${summary.mediaAlreadyPresent} already remote` : ""}.
            {summary.mediaErrors.length > 0 ? (
              <span className="block text-warning">{summary.mediaErrors.join(" ")}</span>
            ) : null}
          </div>
        ) : null}

        {message ? <p className="selectable text-xs text-positive">{message}</p> : null}
        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative"
          >
            <CircleAlert size={14} className="mt-0.5 shrink-0" />
            <span className="selectable">{error}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
