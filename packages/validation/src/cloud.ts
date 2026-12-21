import { z } from "zod";
import { httpsUrlSchema } from "./common";

/**
 * BYO Supabase connection validation.
 *
 * Client apps may ONLY use publishable keys (`sb_publishable_...`). Secret
 * keys (`sb_secret_...`) and legacy `service_role` JWTs bypass RLS and are
 * hard-blocked before they ever reach storage or the network.
 */

export const SUPABASE_PUBLISHABLE_KEY_PREFIX = "sb_publishable_";
export const SUPABASE_SECRET_KEY_PREFIX = "sb_secret_";
export const SUPABASE_PUBLISHABLE_KEY_PATTERN = /^sb_publishable_[A-Za-z0-9_-]{8,}$/;

export type SupabaseKeyRejectionReason = "empty" | "secret_key" | "service_role" | "not_publishable";

export type SupabaseKeyValidation =
  | { ok: true; key: string }
  | { ok: false; reason: SupabaseKeyRejectionReason; message: string };

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    const atobFn = (globalThis as { atob?: (input: string) => string }).atob;
    if (typeof atobFn !== "function") return null;
    const json = atobFn(padded);
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function jwtRole(token: string): string | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  const role = payload.role;
  return typeof role === "string" ? role : null;
}

/**
 * Validate a user-supplied Supabase key. Blocks secret/service-role keys with
 * a specific reason code, then requires the publishable prefix.
 */
export function validateSupabasePublishableKey(rawValue: string): SupabaseKeyValidation {
  const key = rawValue.trim();
  if (key.length === 0) {
    return {
      ok: false,
      reason: "empty",
      message: "Paste your Supabase publishable key (starts with sb_publishable_).",
    };
  }

  const lower = key.toLowerCase();
  const role = jwtRole(key);

  if (key.startsWith(SUPABASE_SECRET_KEY_PREFIX)) {
    return {
      ok: false,
      reason: "secret_key",
      message:
        "This looks like a secret key (sb_secret_...). It bypasses Row-Level Security and cannot be used in the app. Use your sb_publishable_... key instead.",
    };
  }

  if (role === "service_role" || lower.includes("service_role")) {
    return {
      ok: false,
      reason: "service_role",
      message:
        "This looks like a service_role key. It bypasses Row-Level Security and cannot be used in the app. Use your sb_publishable_... key instead.",
    };
  }

  if (!key.startsWith(SUPABASE_PUBLISHABLE_KEY_PREFIX) || !SUPABASE_PUBLISHABLE_KEY_PATTERN.test(key)) {
    const hint =
      role === "anon"
        ? "Legacy anon JWT keys are being retired; copy the sb_publishable_... key from your project's API settings."
        : "Only publishable keys that start with sb_publishable_ are accepted.";
    return { ok: false, reason: "not_publishable", message: hint };
  }

  return { ok: true, key };
}

export function isValidSupabasePublishableKey(rawValue: string): boolean {
  return validateSupabasePublishableKey(rawValue).ok;
}

export const supabasePublishableKeySchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const result = validateSupabasePublishableKey(value);
    if (!result.ok) {
      ctx.addIssue({ code: "custom", message: result.message });
      return z.NEVER;
    }
    return result.key;
  });

/**
 * Supabase project URL: https://<project_ref>.supabase.co (or an https URL
 * for self-hosted Supabase). Trailing slashes are stripped; paths, queries,
 * fragments and embedded credentials are rejected.
 */
export const supabaseProjectUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => /^https:\/\//i.test(value), { error: "Project URL must start with https://" })
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        (url.pathname === "/" || url.pathname === "") &&
        url.search === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  }, { error: "Enter only the project base URL, e.g. https://<project-ref>.supabase.co" })
  .transform((value) => value.replace(/\/+$/, ""));

const SUPABASE_HOSTED_PATTERN = /^([a-z0-9][a-z0-9-]{1,62})\.supabase\.co$/i;

/** Extract the project ref from a hosted Supabase URL, or null for self-hosted/custom domains. */
export function supabaseProjectRefFromUrl(projectUrl: string): string | null {
  try {
    const url = new URL(projectUrl);
    const match = SUPABASE_HOSTED_PATTERN.exec(url.hostname);
    return match?.[1] ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Optional peer key used in sync_cursors when a cloud relay is configured. */
export function supabasePeerKey(projectUrl: string): string | null {
  const ref = supabaseProjectRefFromUrl(projectUrl);
  return ref ? `supabase:${ref}` : null;
}

export const supabaseConnectionSchema = z.object({
  projectUrl: supabaseProjectUrlSchema,
  publishableKey: supabasePublishableKeySchema,
});

export type SupabaseConnection = z.infer<typeof supabaseConnectionSchema>;

/** Stored credential shape (all values live in SecureStore / Stronghold only). */
export const supabaseStoredCredentialsSchema = z.object({
  projectUrl: supabaseProjectUrlSchema,
  publishableKey: supabasePublishableKeySchema,
  /** Signed-in user's Supabase Auth JWT, sent on Authorization (never on apikey). */
  userAccessToken: z.string().min(1).nullable().optional(),
  userRefreshToken: z.string().min(1).nullable().optional(),
});

/** Connection check endpoints: never use GET /rest/v1/ (the OpenAPI root 401s for publishable keys). */
export const SUPABASE_HEALTH_PATH = "/auth/v1/health";

export const SUPABASE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const supabaseEmailSchema = z
  .string()
  .trim()
  .max(320, { error: "Email is too long." })
  .regex(SUPABASE_EMAIL_PATTERN, { error: "Enter a valid email address." });

export const supabasePasswordSchema = z
  .string()
  .min(6, { error: "Password must be at least 6 characters." })
  .max(128, { error: "Password must be at most 128 characters." });

export const SYNC_PASSPHRASE_MIN_LENGTH = 12;
export const SYNC_PASSPHRASE_MAX_LENGTH = 256;

export const syncPassphraseSchema = z
  .string()
  .min(SYNC_PASSPHRASE_MIN_LENGTH, {
    error: `Sync passphrase must be at least ${SYNC_PASSPHRASE_MIN_LENGTH} characters.`,
  })
  .max(SYNC_PASSPHRASE_MAX_LENGTH, {
    error: `Sync passphrase must be at most ${SYNC_PASSPHRASE_MAX_LENGTH} characters.`,
  });

export const httpsOriginSchema = httpsUrlSchema;

export type SupabaseStoredCredentials = z.infer<typeof supabaseStoredCredentialsSchema>;

/**
 * Optional cloud pairing QR payload.
 *
 * Format: pita://cloud?v=1&url=<https project URL>&key=<publishable key>&pass=<sync passphrase>
 * Contains the sync passphrase in plain text: show only while pairing your own phone.
 */
export const CLOUD_QR_VERSION = 1;

export interface CloudQrPayload {
  projectUrl: string;
  publishableKey: string;
  passphrase: string;
}

export type CloudQrParseResult =
  | { ok: true; payload: CloudQrPayload }
  | { ok: false; error: string };

function normalizeCloudQrInput(input: {
  projectUrl: string;
  publishableKey: string;
  passphrase: string;
}): { ok: true; payload: CloudQrPayload } | { ok: false; error: string } {
  const urlResult = supabaseProjectUrlSchema.safeParse(input.projectUrl);
  if (!urlResult.success) {
    return {
      ok: false,
      error: urlResult.error.issues[0]?.message ?? "Invalid Supabase project URL.",
    };
  }
  const keyResult = validateSupabasePublishableKey(input.publishableKey);
  if (!keyResult.ok) return { ok: false, error: keyResult.message };
  const passphraseResult = syncPassphraseSchema.safeParse(input.passphrase);
  if (!passphraseResult.success) {
    return {
      ok: false,
      error: passphraseResult.error.issues[0]?.message ?? "Invalid sync passphrase.",
    };
  }
  return {
    ok: true,
    payload: {
      projectUrl: urlResult.data,
      publishableKey: keyResult.key,
      passphrase: passphraseResult.data,
    },
  };
}

export function buildCloudQr(input: CloudQrPayload): string {
  const normalized = normalizeCloudQrInput(input);
  if (!normalized.ok) throw new RangeError(normalized.error);
  const { projectUrl, publishableKey, passphrase } = normalized.payload;
  const qr = `pita://cloud?v=${CLOUD_QR_VERSION}&url=${encodeURIComponent(projectUrl)}&key=${encodeURIComponent(publishableKey)}&pass=${encodeURIComponent(passphrase)}`;
  if (qr.length > 2300) {
    throw new RangeError("Cloud pairing settings are too large for one QR code.");
  }
  return qr;
}

function decodeCloudQrPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function parseCloudQr(input: string): CloudQrParseResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: "QR code is empty." };
  const match = /^pita:\/\/cloud\/?(?:\?(.*))?$/i.exec(raw);
  if (!match) return { ok: false, error: "This is not a Pita cloud pairing code." };
  const query = match[1] ?? "";
  if (!query) {
    return { ok: false, error: "Cloud pairing QR code is missing settings." };
  }
  const params = new Map<string, string>();
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) return { ok: false, error: "Cloud pairing QR code is malformed." };
    const key = decodeCloudQrPart(pair.slice(0, separator));
    const value = decodeCloudQrPart(pair.slice(separator + 1));
    if (key === null || value === null) {
      return { ok: false, error: "Cloud pairing QR code contains invalid encoding." };
    }
    params.set(key, value);
  }
  const version = params.get("v");
  if (version !== undefined && version !== String(CLOUD_QR_VERSION)) {
    return { ok: false, error: "This cloud pairing QR code uses an unsupported version." };
  }
  const normalized = normalizeCloudQrInput({
    projectUrl: params.get("url") ?? "",
    publishableKey: params.get("key") ?? "",
    passphrase: params.get("pass") ?? "",
  });
  if (!normalized.ok) return { ok: false, error: normalized.error };
  return normalized;
}
