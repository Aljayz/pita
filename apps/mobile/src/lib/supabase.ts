import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  SUPABASE_HEALTH_PATH,
  supabaseConnectionSchema,
  supabaseProjectUrlSchema,
  validateSupabasePublishableKey,
} from "@pita/validation";

export interface SupabaseRuntimeCredentials {
  projectUrl: string;
  publishableKey: string;
  /** Signed-in user's Supabase Auth JWT. Sent on Authorization only. */
  userAccessToken?: string | null;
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
 * Build a fetch that always puts the publishable key on `apikey` and only the
 * user's JWT (if any) on `Authorization`. supabase-js would otherwise send the
 * key as a Bearer token on Authorization.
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
      headers.delete("Authorization");
    }
    return fetch(input, { ...init, headers });
  };
}

let cachedClient: { fingerprint: string; client: SupabaseClient } | null = null;

/** Lazily create the Supabase client only when the user configured their own project. */
export function getPitaSupabaseClient(input: SupabaseRuntimeCredentials): SupabaseClient {
  const credentials = assertValidSupabaseCredentials(input);
  const fingerprint = `${credentials.projectUrl}|${credentials.publishableKey}|${credentials.userAccessToken ?? ""}`;
  if (cachedClient && cachedClient.fingerprint === fingerprint) {
    return cachedClient.client;
  }
  const client = createClient(credentials.projectUrl, credentials.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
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
