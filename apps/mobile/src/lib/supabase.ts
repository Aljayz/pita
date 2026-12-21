import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import {
  SUPABASE_HEALTH_PATH,
  supabaseConnectionSchema,
  supabaseProjectUrlSchema,
  validateSupabasePublishableKey,
} from "@pita/validation";
import {
  SUPABASE_AUTH_STORAGE_KEY,
  clearSupabaseSession,
  supabaseAuthStorage,
} from "./secure-store";

export interface SupabaseRuntimeCredentials {
  projectUrl: string;
  publishableKey: string;
  /** Signed-in user's Supabase Auth JWT. Sent on Authorization only. */
  userAccessToken?: string | null;
}

export interface SupabaseAuthInput extends SupabaseRuntimeCredentials {
  email: string;
  password: string;
}

export interface SupabaseSessionInfo {
  signedIn: boolean;
  email: string | null;
  userId: string | null;
  expiresAt: number | null;
}

/**
 * Validate BYO Supabase credentials. Hard-blocks sb_secret_... and
 * service_role keys before they reach storage or the network.
 */
export function assertValidSupabaseCredentials(
  input: SupabaseRuntimeCredentials,
): SupabaseRuntimeCredentials {
  const url = supabaseProjectUrlSchema.parse(input.projectUrl);
  const keyResult = validateSupabasePublishableKey(input.publishableKey);
  if (!keyResult.ok) {
    throw new Error(keyResult.message);
  }
  return {
    projectUrl: url,
    publishableKey: keyResult.key,
    userAccessToken: input.userAccessToken ?? null,
  };
}

/**
 * Build a fetch that always puts the publishable key on `apikey` and keeps only
 * a user JWT on `Authorization`. supabase-js may send the publishable key as a
 * Bearer token; strip that so non-JWT publishable keys stay on `apikey`.
 */
export function buildSupabaseFetch(credentials: SupabaseRuntimeCredentials): typeof fetch {
  const { publishableKey, userAccessToken } = credentials;
  return (input, init) => {
    const baseHeaders =
      init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(baseHeaders);
    headers.set("apikey", publishableKey);
    if (userAccessToken) {
      headers.set("Authorization", `Bearer ${userAccessToken}`);
    } else {
      const current = headers.get("Authorization");
      if (current === `Bearer ${publishableKey}`) {
        headers.delete("Authorization");
      }
    }
    return fetch(input, { ...init, headers });
  };
}

let cachedClient: { fingerprint: string; client: SupabaseClient } | null = null;

/**
 * Lazily create the Supabase client only when the user configured their own
 * project. The auth client persists and refreshes the session in SecureStore.
 */
export function getPitaSupabaseClient(input: SupabaseRuntimeCredentials): SupabaseClient {
  const credentials = assertValidSupabaseCredentials(input);
  const fingerprint = `${credentials.projectUrl}|${credentials.publishableKey}|${credentials.userAccessToken ?? ""}`;
  if (cachedClient && cachedClient.fingerprint === fingerprint) {
    return cachedClient.client;
  }
  const client = createClient(credentials.projectUrl, credentials.publishableKey, {
    auth: {
      storage: supabaseAuthStorage,
      storageKey: SUPABASE_AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
    global: {
      fetch: buildSupabaseFetch(credentials),
      headers: { apikey: credentials.publishableKey },
    },
  });
  cachedClient = { fingerprint, client };
  return client;
}

export function resetPitaSupabaseClient(): void {
  cachedClient = null;
}

function authCredentials(input: SupabaseRuntimeCredentials): SupabaseRuntimeCredentials {
  return assertValidSupabaseCredentials({
    projectUrl: input.projectUrl,
    publishableKey: input.publishableKey,
    userAccessToken: null,
  });
}

function describeAuthError(error: unknown, fallback: string): Error {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message: unknown }).message);
    if (message.trim()) return new Error(message);
  }
  if (error instanceof Error && error.message) return error;
  return new Error(fallback);
}

export function sessionInfoFromSession(session: Session | null): SupabaseSessionInfo {
  if (!session) {
    return { signedIn: false, email: null, userId: null, expiresAt: null };
  }
  return {
    signedIn: true,
    email: session.user?.email ?? null,
    userId: session.user?.id ?? null,
    expiresAt: session.expires_at ?? null,
  };
}

/** Read the stored Supabase session and refresh it when it is about to expire. */
export async function getValidSupabaseSession(
  input: SupabaseRuntimeCredentials,
): Promise<Session | null> {
  const client = getPitaSupabaseClient(authCredentials(input));
  const { data, error } = await client.auth.getSession();
  if (error) throw describeAuthError(error, "Could not read your Supabase session.");
  let session = data.session;
  if (!session) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = session.expires_at ?? 0;
  if (expiresAt > 0 && expiresAt <= nowSec + 60) {
    const refreshed = await client.auth.refreshSession();
    if (refreshed.error || !refreshed.data.session) {
      await clearSupabaseSession().catch(() => undefined);
      throw describeAuthError(
        refreshed.error,
        "Your Supabase session expired. Sign in again.",
      );
    }
    session = refreshed.data.session;
  }
  return session;
}

export async function getValidSupabaseAccessToken(
  input: SupabaseRuntimeCredentials,
): Promise<string> {
  const session = await getValidSupabaseSession(input);
  if (!session?.access_token) {
    throw new Error("Sign in to your Supabase account before using cloud sync.");
  }
  return session.access_token;
}

export async function getSupabaseSessionInfo(
  input: SupabaseRuntimeCredentials,
): Promise<SupabaseSessionInfo> {
  try {
    const session = await getValidSupabaseSession(input);
    return sessionInfoFromSession(session);
  } catch {
    return sessionInfoFromSession(null);
  }
}

export async function signInWithSupabasePassword(
  input: SupabaseAuthInput,
): Promise<SupabaseSessionInfo> {
  const credentials = authCredentials(input);
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password) {
    throw new Error("Enter your Supabase email and password.");
  }
  const client = getPitaSupabaseClient(credentials);
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: input.password,
  });
  if (error) throw describeAuthError(error, "Could not sign in to Supabase.");
  if (!data.session) throw new Error("Supabase did not return a session. Check your email confirmation.");
  return sessionInfoFromSession(data.session);
}

export interface SupabaseSignUpResult {
  info: SupabaseSessionInfo;
  needsEmailConfirmation: boolean;
}

export async function signUpWithSupabasePassword(
  input: SupabaseAuthInput,
): Promise<SupabaseSignUpResult> {
  const credentials = authCredentials(input);
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password) {
    throw new Error("Enter an email and a password of at least 6 characters.");
  }
  if (input.password.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }
  const client = getPitaSupabaseClient(credentials);
  const { data, error } = await client.auth.signUp({
    email,
    password: input.password,
  });
  if (error) throw describeAuthError(error, "Could not create the Supabase account.");
  return {
    info: sessionInfoFromSession(data.session ?? null),
    needsEmailConfirmation: !data.session,
  };
}

export async function signOutSupabase(input: SupabaseRuntimeCredentials): Promise<void> {
  try {
    const client = getPitaSupabaseClient(authCredentials(input));
    await client.auth.signOut({ scope: "local" });
  } catch {
    // Local sign-out must still succeed when the network is unavailable.
  } finally {
    await clearSupabaseSession();
  }
}

export interface SupabaseConnectionTestResult {
  ok: boolean;
  status: number | null;
  message: string;
}

/**
 * Connection check via /auth/v1/health. Never uses GET /rest/v1/ because the
 * OpenAPI root returns 401 for publishable keys even when the key is valid.
 */
export async function testSupabaseConnection(
  input: SupabaseRuntimeCredentials,
): Promise<SupabaseConnectionTestResult> {
  let credentials: SupabaseRuntimeCredentials;
  try {
    credentials = assertValidSupabaseCredentials(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid Supabase credentials.";
    return {
      ok: false,
      status: null,
      message: message.toLowerCase().includes("security")
        ? "Secret keys cannot be used in the app. Use the publishable key from your Supabase project settings (starts with sb_publishable_)."
        : message,
    };
  }

  const headers: Record<string, string> = { apikey: credentials.publishableKey };
  if (credentials.userAccessToken) {
    headers.Authorization = `Bearer ${credentials.userAccessToken}`;
  }

  try {
    const response = await fetch(`${credentials.projectUrl}${SUPABASE_HEALTH_PATH}`, {
      method: "GET",
      headers,
    });
    return {
      ok: response.ok,
      status: response.status,
      message: response.ok
        ? "Connected to your Supabase project."
        : "Could not connect to Supabase. Check the project address and publishable key, then try again.",
    };
  } catch {
    return {
      ok: false,
      status: null,
      message:
        "Could not reach Supabase. Check your internet connection and the project address, then try again.",
    };
  }
}

export { supabaseConnectionSchema };
