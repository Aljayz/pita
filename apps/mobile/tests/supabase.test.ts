import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const storage = new Map<string, string>();
  const clearSupabaseSession = vi.fn(async () => {
    storage.clear();
  });
  return { storage, clearSupabaseSession };
});

vi.mock("../src/lib/secure-store", () => ({
  SUPABASE_AUTH_STORAGE_KEY: "pita.supabase.auth.session",
  clearSupabaseSession: mocks.clearSupabaseSession,
  supabaseAuthStorage: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mocks.storage.set(key, value);
    },
    removeItem: async (key: string) => {
      mocks.storage.delete(key);
    },
  },
}));

import {
  buildSupabaseFetch,
  getSupabaseSessionInfo,
  getValidSupabaseAccessToken,
  resetPitaSupabaseClient,
  signInWithSupabasePassword,
  signOutSupabase,
  signUpWithSupabasePassword,
  testSupabaseConnection,
} from "../src/lib/supabase";

const PROJECT_URL = "https://abcdefghijklmnop.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_test_key_1234567890";
const EMAIL = "pita@example.com";
const PASSWORD = "test-password-123";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const STORAGE_KEY = "pita.supabase.auth.session";

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function makeJwt(email: string, version: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    sub: USER_ID,
    email,
    role: "authenticated",
    v: version,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.mock-signature`;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installMockSupabase() {
  const calls: RecordedCall[] = [];
  let version = 0;
  let accessToken = "";
  let refreshToken = "";
  let signupNeedsConfirmation = false;

  const issueSession = (email: string) => {
    version += 1;
    accessToken = makeJwt(email, version);
    refreshToken = `refresh-token-${version}`;
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: 3600,
      user: { id: USER_ID, email, aud: "authenticated", role: "authenticated" },
    };
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? undefined);
    const headerMap: Record<string, string> = {};
    headers.forEach((value, key) => {
      headerMap[key.toLowerCase()] = value;
    });
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, method, headers: headerMap, body });
    const path = new URL(url).pathname + new URL(url).search;

    if (apikey(headers) !== PUBLISHABLE_KEY) {
      return jsonResponse({ message: "invalid api key" }, 401);
    }

    if (path === "/auth/v1/health" && method === "GET") {
      return jsonResponse({ ok: true });
    }

    if (path === "/auth/v1/token?grant_type=password" && method === "POST") {
      const payload = body as { email?: string; password?: string } | null;
      if (payload?.email !== EMAIL || payload?.password !== PASSWORD) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid login credentials" }, 400);
      }
      return jsonResponse(issueSession(EMAIL));
    }

    if (path === "/auth/v1/token?grant_type=refresh_token" && method === "POST") {
      const payload = body as { refresh_token?: string } | null;
      if (!payload?.refresh_token || payload.refresh_token !== refreshToken || !accessToken) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid refresh token" }, 400);
      }
      return jsonResponse(issueSession(EMAIL));
    }

    if (path === "/auth/v1/signup" && method === "POST") {
      const payload = body as { email?: string; password?: string } | null;
      if (!payload?.email || !payload.password || payload.password.length < 6) {
        return jsonResponse({ message: "Signup requires a valid email and password" }, 400);
      }
      if (payload.email === "confirm@example.com") {
        signupNeedsConfirmation = true;
        return jsonResponse({
          id: USER_ID,
          email: payload.email,
          aud: "authenticated",
          role: "authenticated",
        });
      }
      return jsonResponse(issueSession(payload.email));
    }

    if (path === "/auth/v1/logout" && method === "POST") {
      return new Response(null, { status: 204 });
    }

    return jsonResponse({ message: `Unexpected route: ${method} ${path}` }, 404);
  });

  vi.stubGlobal("fetch", fetchMock);
  return {
    calls,
    fetchMock,
    getAccessToken: () => accessToken,
    getRefreshToken: () => refreshToken,
    getVersion: () => version,
    didRequestSignupConfirmation: () => signupNeedsConfirmation,
  };
}

function apikey(headers: Headers): string | null {
  return headers.get("apikey");
}

describe("mobile Supabase auth with mocked responses", () => {
  beforeEach(() => {
    mocks.storage.clear();
    mocks.clearSupabaseSession.mockClear();
    resetPitaSupabaseClient();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("signs in with email and password, stores the session, and reads a valid token", async () => {
    const mock = installMockSupabase();
    const info = await signInWithSupabasePassword({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      email: " Pita@Example.com ",
      password: PASSWORD,
    });

    expect(info).toMatchObject({
      signedIn: true,
      email: EMAIL,
      userId: USER_ID,
    });
    expect(typeof info.expiresAt).toBe("number");
    expect(mocks.storage.has(STORAGE_KEY)).toBe(true);

    const tokenCall = mock.calls.find((call) => call.url.includes("/auth/v1/token?grant_type=password"));
    expect(tokenCall?.headers.apikey).toBe(PUBLISHABLE_KEY);
    expect(tokenCall?.headers.authorization).toBeUndefined();
    expect(tokenCall?.body).toMatchObject({ email: EMAIL, password: PASSWORD });

    const token = await getValidSupabaseAccessToken({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
    });
    expect(token).toBe(mock.getAccessToken());

    const sessionInfo = await getSupabaseSessionInfo({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
    });
    expect(sessionInfo).toMatchObject({ signedIn: true, email: EMAIL, userId: USER_ID });
  });

  it("refreshes an expiring session through the mocked refresh endpoint", async () => {
    const mock = installMockSupabase();
    await signInWithSupabasePassword({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      email: EMAIL,
      password: PASSWORD,
    });
    const firstToken = mock.getAccessToken();

    const stored = JSON.parse(mocks.storage.get(STORAGE_KEY) ?? "{}") as {
      expires_at?: number;
      [key: string]: unknown;
    };
    stored.expires_at = Math.floor(Date.now() / 1000) - 10;
    mocks.storage.set(STORAGE_KEY, JSON.stringify(stored));

    const token = await getValidSupabaseAccessToken({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
    });
    expect(token).not.toBe(firstToken);
    expect(token).toBe(mock.getAccessToken());
    expect(
      mock.calls.some((call) => call.url.includes("/auth/v1/token?grant_type=refresh_token")),
    ).toBe(true);
    expect(mock.getVersion()).toBe(2);
  });

  it("reports invalid credentials and sign-up confirmation without a live project", async () => {
    installMockSupabase();
    await expect(
      signInWithSupabasePassword({
        projectUrl: PROJECT_URL,
        publishableKey: PUBLISHABLE_KEY,
        email: EMAIL,
        password: "wrong-password",
      }),
    ).rejects.toThrow(/invalid login credentials/i);

    resetPitaSupabaseClient();
    const confirmed = await signUpWithSupabasePassword({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      email: "confirm@example.com",
      password: PASSWORD,
    });
    expect(confirmed.needsEmailConfirmation).toBe(true);
    expect(confirmed.info.signedIn).toBe(false);

    resetPitaSupabaseClient();
    const created = await signUpWithSupabasePassword({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      email: "new@example.com",
      password: PASSWORD,
    });
    expect(created.needsEmailConfirmation).toBe(false);
    expect(created.info.signedIn).toBe(true);
  });

  it("signs out locally, clears the stored session, and keeps the publishable key on apikey", async () => {
    const mock = installMockSupabase();
    await signInWithSupabasePassword({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      email: EMAIL,
      password: PASSWORD,
    });
    await signOutSupabase({ projectUrl: PROJECT_URL, publishableKey: PUBLISHABLE_KEY });
    expect(mocks.clearSupabaseSession).toHaveBeenCalled();
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false);
    expect(await getSupabaseSessionInfo({ projectUrl: PROJECT_URL, publishableKey: PUBLISHABLE_KEY })).toEqual({
      signedIn: false,
      email: null,
      userId: null,
      expiresAt: null,
    });

    const wrapped = buildSupabaseFetch({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      userAccessToken: "user.jwt.token",
    });
    await wrapped(`${PROJECT_URL}/auth/v1/health`, {
      headers: { Authorization: `Bearer ${PUBLISHABLE_KEY}` },
    });
    const healthCall = mock.calls.at(-1);
    expect(healthCall?.headers.apikey).toBe(PUBLISHABLE_KEY);
    expect(healthCall?.headers.authorization).toBe("Bearer user.jwt.token");
  });

  it("checks connection health and blocks secret keys before network access", async () => {
    const mock = installMockSupabase();
    const ok = await testSupabaseConnection({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
    });
    expect(ok).toEqual({ ok: true, status: 200, message: "Connected to your Supabase project." });
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.headers.apikey).toBe(PUBLISHABLE_KEY);

    const callsBefore = mock.calls.length;
    const blocked = await testSupabaseConnection({
      projectUrl: PROJECT_URL,
      publishableKey: "sb_secret_do_not_use_1234567890",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toMatch(/publishable key/i);
    expect(mock.calls.length).toBe(callsBefore);
  });
});
