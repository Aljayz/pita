import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Lock,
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
import { buildPairingQr } from "@pita/validation";
import {
  listSyncPeers,
  revealPairingSecret,
  rotatePairingSecret,
  setPairingSecret,
  startSyncListener,
  stopSyncListener,
  syncStatus,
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
      setError(refreshError instanceof Error ? refreshError.message : String(refreshError));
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
      ? "Running"
      : listener?.status === "starting"
        ? "Starting"
        : listener?.status === "error"
          ? "Error"
          : "Stopped";

  const visibleSecret = rotatedSecret ?? revealedSecret;
  const endpointOptions: SyncEndpoint[] = running
    ? status?.endpoints && status.endpoints.length > 0
      ? status.endpoints
      : listener?.boundAddr && !isWildcardHost(hostFromAddress(listener.boundAddr))
        ? [
            {
              label: isLoopbackHost(hostFromAddress(listener.boundAddr))
                ? "Loopback (ADB reverse only)"
                : "Active listener",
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
        notify("ok", "Sync listener stopped.");
        await refresh(false);
      } catch (stopError) {
        setError(stopError instanceof Error ? stopError.message : String(stopError));
      } finally {
        setActionBusy(null);
      }
      return;
    }
    const bind = bindInput.trim();
    if (!bind) {
      setError("Enter a bind address such as 0.0.0.0:47821 or your Tailscale IP.");
      return;
    }
    setActionBusy("listener");
    try {
      await startSyncListener(bind);
      notify("ok", `Sync listener starting on ${bind}.`);
      await refresh(false);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : String(startError));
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
      setSecretError(revealError instanceof Error ? revealError.message : String(revealError));
    }
  };

  const handleCopy = async (text: string) => {
    const copied = await copyText(text);
    if (copied) notify("ok", "Pairing secret copied to clipboard.");
    else notify("error", "Could not copy automatically. Select the secret and copy it manually.");
  };

  const handleRotate = async () => {
    if (actionBusy) return;
    if (
      !window.confirm(
        "Rotate the pairing secret? Phones paired with the old secret must enter the new one.",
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
      notify("ok", "Pairing secret rotated. Copy it now.");
      await refresh(false);
    } catch (rotateError) {
      setSecretError(rotateError instanceof Error ? rotateError.message : String(rotateError));
    } finally {
      setActionBusy(null);
    }
  };

  const handleSaveCustomSecret = async () => {
    if (actionBusy) return;
    const secret = customSecret.trim();
    setSecretError(null);
    if (secret.length < 16) {
      setSecretError("Pairing secret must be at least 16 characters.");
      return;
    }
    if (/\s/.test(secret)) {
      setSecretError("Pairing secret cannot contain spaces.");
      return;
    }
    setActionBusy("save-secret");
    try {
      const masked = await setPairingSecret(secret);
      setCustomSecret("");
      setRevealedSecret(null);
      setRotatedSecret(null);
      if (showQr) setQrSecret(secret);
      notify("ok", `Pairing secret saved (${masked}).`);
      await refresh(false);
    } catch (saveError) {
      setSecretError(saveError instanceof Error ? saveError.message : String(saveError));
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
      setQrError("Start the sync listener before showing a pairing QR code.");
      return;
    }
    if (!activeEndpoint) {
      setQrError(
        "No reachable Tailscale or local network address is available. Bind the listener to 0.0.0.0:47821 or your Tailscale IP.",
      );
      return;
    }
    try {
      const secret = visibleSecret ?? (await revealPairingSecret());
      setQrSecret(secret);
      setShowQr(true);
    } catch (qrRevealError) {
      setQrError(qrRevealError instanceof Error ? qrRevealError.message : String(qrRevealError));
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
      qrBuildError = qrError instanceof Error ? qrError.message : String(qrError);
    }
  }

  const maskedSecret = status?.pairingSecretMasked ?? "Not configured";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Sync Peers</h1>
            <Pill tone={listenerTone}>{listenerLabel}</Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Local P2P server, phone pairing secret and active peer connections.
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
                ? `${peers.length} authenticated ${peers.length === 1 ? "peer" : "peers"} discovered`
                : "Peer discovery active · waiting for a paired phone"
              : "Peer discovery idle"}
          </span>
          {lastActivity ? (
            <span>
              Last push {formatTime(lastActivity.receivedAt)} · {lastActivity.acceptedChanges}{" "}
              {lastActivity.acceptedChanges === 1 ? "change" : "changes"}
              {lastActivity.conflictsResolved > 0
                ? ` · ${lastActivity.conflictsResolved} ${lastActivity.conflictsResolved === 1 ? "conflict" : "conflicts"} resolved by LWW`
                : ""}
            </span>
          ) : (
            <span>No inbound phone pushes yet</span>
          )}
          {running ? (
            <span className="ml-auto inline-flex items-center gap-1.5">
              <LoaderCircle size={11} className="animate-spin" />
              Polling peers every 2s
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
                  Local Axum sync listener
                </h2>
              </div>
              <Pill tone={listenerTone}>{listenerLabel}</Pill>
            </header>
            <div className="flex flex-col gap-4 p-4">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-line bg-surface-muted/40 p-3 text-xs">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                    Desktop device id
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

              <div className="flex flex-wrap items-end gap-2">
                <Field
                  label="Bind address (host:port)"
                  hint="Use 0.0.0.0:47821 to listen on Tailscale and local Wi-Fi, or bind a specific Tailscale/LAN IP."
                  className="min-w-[240px] flex-1"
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
                <Button
                  variant={running ? "danger" : "primary"}
                  onClick={() => void handleToggleListener()}
                  loading={actionBusy === "listener"}
                  disabled={actionBusy !== null && actionBusy !== "listener"}
                  className="mb-[22px]"
                >
                  {running ? <Square size={13} /> : <Play size={13} />}
                  {running ? "Stop listener" : "Start listener"}
                </Button>
              </div>

              {listener?.error ? (
                <div className="flex items-start gap-2 rounded-lg border border-negative/20 bg-negative-soft px-3 py-2 text-xs text-negative">
                  <CircleAlert size={14} className="mt-0.5 shrink-0" />
                  <span className="selectable">{listener.error}</span>
                </div>
              ) : null}

              <div className="flex items-start gap-2 rounded-lg border border-line bg-surface-muted/40 px-3 py-2.5 text-[11px] leading-4 text-muted">
                <Lock size={13} className="mt-0.5 shrink-0 text-accent" />
                <span>
                  The listener auto-starts on launch using <code className="font-mono">PITA_TAILSCALE_BIND</code>{" "}
                  (default <code className="font-mono">0.0.0.0:47821</code>). Every sync route except{" "}
                  <code className="font-mono">/v1/health</code> requires an HMAC-SHA256 signature with the
                  pairing secret. Media route uploads are verified against their SHA-256 digest.
                </span>
              </div>
            </div>
          </section>

          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-5">
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <KeyRound size={15} className="text-accent" />
                <h2 className="text-sm font-semibold tracking-tight text-ink">Pairing secret</h2>
              </div>
              {status?.pairingSecretManagedByEnv ? (
                <Pill tone="warning">Env managed</Pill>
              ) : (
                <Pill tone="neutral">Stronghold vault</Pill>
              )}
            </header>
            <div className="flex flex-col gap-3 p-4">
              {status?.pairingSecretManagedByEnv ? (
                <div className="rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-[11px] leading-4 text-warning">
                  PITA_SYNC_SECRET is set in this environment. It overrides the stored vault secret
                  every time the desktop app launches.
                </div>
              ) : null}

              <div className="rounded-lg border border-line bg-surface-muted/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                    {rotatedSecret ? "New secret · shown once" : "Current secret"}
                  </span>
                  {rotatedSecret ? <Pill tone="positive">Rotated</Pill> : null}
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
                    {revealedSecret ? "Hide" : "Reveal"}
                  </Button>
                  {visibleSecret ? (
                    <Button size="sm" variant="secondary" onClick={() => void handleCopy(visibleSecret)}>
                      <Copy size={13} />
                      Copy secret
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleRotate()}
                    loading={actionBusy === "rotate"}
                  >
                    <RotateCw size={13} />
                    Rotate
                  </Button>
                </div>
                {rotatedSecret ? (
                  <p className="mt-2 text-[11px] leading-4 text-positive">
                    Copy this secret now. It is not shown again. Update the pairing secret on your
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
                  label="Set a custom secret"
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
                      aria-label="Custom pairing secret"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCustomSecret((current) => !current)}
                      className="rounded-lg p-2 text-muted transition-colors hover:bg-surface-muted hover:text-ink"
                      aria-label={showCustomSecret ? "Hide custom secret" : "Show custom secret"}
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
                  Save secret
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
                    Keep the listener running and reachable over Tailscale or local Wi-Fi.
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-accent">
                    2
                  </span>
                  <span>
                    On the phone open <span className="font-medium text-ink">Sync</span>, choose{" "}
                    <span className="font-medium text-ink">Desktop P2P</span> and tap{" "}
                    <span className="font-medium text-ink">Scan desktop QR</span>.
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-accent">
                    3
                  </span>
                  <span>
                    Point the camera at the code below. The phone saves the endpoint and HMAC
                    secret in SecureStore, then verifies the signed P2P link.
                  </span>
                </li>
              </ol>

              {loopbackBind ? (
                <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-soft px-3 py-2.5 text-[11px] leading-4 text-warning">
                  <CircleAlert size={13} className="mt-0.5 shrink-0" />
                  <span>
                    The listener is bound to loopback, so a phone cannot reach it. Change the bind
                    address to <code className="font-mono">0.0.0.0:47821</code> or your Tailscale IP,
                    then restart the listener.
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
                {showQr ? "Hide pairing QR" : "Show pairing QR"}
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
                        Phone-facing address
                      </span>
                      <Select
                        value={activeEndpoint.url}
                        onChange={(event) => setSelectedEndpointUrl(event.target.value)}
                        className="font-mono text-xs"
                        aria-label="Pairing endpoint address"
                      >
                        {endpointOptions.map((endpoint) => (
                          <option key={endpoint.url} value={endpoint.url}>
                            {endpoint.label} · {endpoint.url}
                          </option>
                        ))}
                      </Select>
                    </label>
                  ) : null}
                  <div className="rounded-xl border border-line bg-white p-3 shadow-[0_1px_2px_rgba(20,32,27,0.06),0_8px_18px_-10px_rgba(20,32,27,0.18)]">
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
                      Port {activeEndpointPort} · v1 payload · HMAC-SHA256
                    </div>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[11px] leading-4 text-muted">
                    <ShieldCheck size={13} className="mt-0.5 shrink-0 text-accent" />
                    <span>
                      This code contains the current pairing secret. Show it only while scanning on
                      your own phone.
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
                  Manual fallback: enter endpoint{" "}
                  <code className="break-all rounded bg-surface-muted px-1 py-0.5 font-mono text-[11px] text-ink">
                    {manualEndpointUrl}
                  </code>{" "}
                  and the pairing secret above.
                </p>
              ) : null}
            </div>
          </section>

          <section className="col-span-12 overflow-hidden rounded-xl border border-line bg-surface xl:col-span-8">
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <Smartphone size={15} className="text-accent" />
                <h2 className="text-sm font-semibold tracking-tight text-ink">
                  Active peer connections
                </h2>
                <Pill tone={peers.length > 0 ? "accent" : "neutral"}>{peers.length}</Pill>
              </div>
              <span className="text-[11px] text-muted">Authenticated requests · refreshes every 2s</span>
            </header>
            {peers.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Smartphone size={20} />}
                  title="No authenticated peers yet"
                  body="When a phone signs a sync request with the pairing secret, its device id and latest endpoint appear here."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[560px]">
                  <div className="grid grid-cols-[minmax(0,1.5fr)_120px_minmax(0,1fr)_90px] gap-3 border-b border-line bg-surface-muted/50 px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted">
                    <span>Peer device</span>
                    <span>Last seen</span>
                    <span>Last request</span>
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
            Field-level LWW deltas only
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-positive" />
            Media verified by SHA-256 content address
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-positive" />
            Peer requests tracked by X-Device-Id signature
          </span>
          <span className="ml-auto font-mono">
            {status ? `device ${status.deviceId}` : ""}
          </span>
        </div>
      </div>
    </div>
  );
}
