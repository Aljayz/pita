import { describe, expect, it } from "vitest";
import {
  CloudRelayError,
  E2EE_ENVELOPE_PREFIX,
  E2EE_MEDIA_MAGIC,
  createCloudE2ee,
  createSupabaseCloudRelay,
  deriveSyncKeyHex,
  formatHlc,
  sha256HexBytes,
  type HlcChange,
} from "../src";

/**
 * Offline Supabase mock.
 *
 * No live project or environment variables are used. This fake implements the
 * small subset of Auth, PostgREST and Storage that Pita talks to, including
 * user-scoped RLS behavior, append-only sync_changes, and private media paths.
 */

const PROJECT_URL = "https://abcdefghijklmnop.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_test_key_1234567890";
const EMAIL = "pita@example.com";
const PASSWORD = "test-password-123";
const PASSPHRASE = "correct horse battery staple";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";

interface StoredRow {
  user_id: string;
  hlc: string;
  table_name: string;
  row_id: string;
  column_name: string;
  value_json: string | null;
  origin_device_id: string;
  created_at: string;
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
}

function makeJwt(sub: string, email: string, version: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    sub,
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

function createMockSupabase() {
  const rows: StoredRow[] = [];
  const objects = new Map<string, Uint8Array>();
  const calls: RecordedCall[] = [];
  let tokenVersion = 0;
  let accessToken = "";
  let refreshToken = "";

  const issueSession = () => {
    tokenVersion += 1;
    accessToken = makeJwt(USER_ID, EMAIL, tokenVersion);
    refreshToken = `refresh-token-${tokenVersion}`;
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: 3600,
      user: { id: USER_ID, email: EMAIL },
    };
  };

  const readJsonBody = (body: BodyInit | null | undefined): unknown =>
    typeof body === "string" ? JSON.parse(body) : null;

  const readBytes = (body: BodyInit | null | undefined): Uint8Array => {
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    throw new Error("Mock Supabase expected a binary upload body.");
  };

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? undefined);
    const headerMap: Record<string, string> = {};
    headers.forEach((value, key) => {
      headerMap[key.toLowerCase()] = value;
    });
    calls.push({ url, method, headers: headerMap });

    const parsedUrl = new URL(url);
    const path = `${parsedUrl.pathname}${parsedUrl.search}`;
    const apikey = headers.get("apikey");
    const authorization = headers.get("authorization");
    const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
    const requireUser = (): string | null => {
      if (apikey !== PUBLISHABLE_KEY) return null;
      // The publishable key must never be accepted as the user JWT.
      if (!bearer || bearer === PUBLISHABLE_KEY) return null;
      return bearer === accessToken ? USER_ID : null;
    };

    if (path === "/auth/v1/health" && method === "GET") {
      return apikey === PUBLISHABLE_KEY
        ? jsonResponse({ ok: true })
        : jsonResponse({ message: "invalid api key" }, 401);
    }

    if (path === "/auth/v1/token?grant_type=password" && method === "POST") {
      if (apikey !== PUBLISHABLE_KEY) return jsonResponse({ message: "invalid api key" }, 401);
      const body = readJsonBody(init?.body) as { email?: string; password?: string } | null;
      if (body?.email !== EMAIL || body?.password !== PASSWORD) {
        return jsonResponse(
          { error: "invalid_grant", error_description: "Invalid login credentials" },
          400,
        );
      }
      return jsonResponse(issueSession());
    }

    if (path === "/auth/v1/token?grant_type=refresh_token" && method === "POST") {
      if (apikey !== PUBLISHABLE_KEY) return jsonResponse({ message: "invalid api key" }, 401);
      const body = readJsonBody(init?.body) as { refresh_token?: string } | null;
      if (!body?.refresh_token || body.refresh_token !== refreshToken || !accessToken) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid refresh token" }, 400);
      }
      return jsonResponse(issueSession());
    }

    if (path === "/auth/v1/signup" && method === "POST") {
      if (apikey !== PUBLISHABLE_KEY) return jsonResponse({ message: "invalid api key" }, 401);
      const body = readJsonBody(init?.body) as { email?: string; password?: string } | null;
      if (!body?.email || !body.password || body.password.length < 6) {
        return jsonResponse({ message: "Signup requires a valid email and password" }, 400);
      }
      return jsonResponse({
        user: { id: USER_ID, email: body.email },
        session: issueSession(),
      });
    }

    if (path === "/auth/v1/logout" && method === "POST") {
      return new Response(null, { status: 204 });
    }

    if (path === "/rest/v1/rpc/pull_sync_changes" && method === "POST") {
      const subject = requireUser();
      if (!subject) return jsonResponse({ message: "JWT required" }, 401);
      const body = readJsonBody(init?.body) as { p_since_hlc?: string | null; p_limit?: number } | null;
      const limit = Math.max(1, Math.min(body?.p_limit ?? 500, 1000));
      const since = body?.p_since_hlc ?? null;
      let selected = rows
        .filter((row) => row.user_id === subject && (since === null || row.hlc > since))
        .sort((a, b) =>
          a.hlc.localeCompare(b.hlc) ||
          a.table_name.localeCompare(b.table_name) ||
          a.row_id.localeCompare(b.row_id) ||
          a.column_name.localeCompare(b.column_name),
        );
      if (selected.length > limit) {
        const boundary = selected[limit - 1]!.hlc;
        selected = selected.filter((row) => row.hlc <= boundary);
      }
      return jsonResponse(selected);
    }

    if (path.startsWith("/rest/v1/sync_changes") && method === "GET") {
      const subject = requireUser();
      if (!subject) return jsonResponse({ message: "JWT required" }, 401);
      // RLS: never expose another user's rows even when filtering by user_id.
      const userFilter = parsedUrl.searchParams.get("user_id");
      const rowsForUser =
        userFilter?.startsWith("neq.")
          ? rows.filter((row) => row.user_id !== subject && row.user_id !== userFilter.slice(4))
          : rows.filter((row) => row.user_id === subject);
      return jsonResponse(rowsForUser);
    }

    if (path.startsWith("/rest/v1/sync_changes") && method === "POST") {
      const subject = requireUser();
      if (!subject) return jsonResponse({ message: "JWT required" }, 401);
      const parsedBody = readJsonBody(init?.body);
      const batch = Array.isArray(parsedBody)
        ? parsedBody
        : parsedBody && typeof parsedBody === "object"
          ? [parsedBody]
          : null;
      if (!batch) return jsonResponse({ message: "Expected an array" }, 400);
      const inserted: StoredRow[] = [];
      for (const raw of batch) {
        const item = raw as Record<string, unknown>;
        if (item.user_id !== undefined && item.user_id !== subject) {
          return jsonResponse({ message: "new row violates row-level security policy" }, 403);
        }
        const row: StoredRow = {
          user_id: subject,
          hlc: String(item.hlc),
          table_name: String(item.table_name),
          row_id: String(item.row_id),
          column_name: String(item.column_name),
          value_json: item.value_json === null || item.value_json === undefined ? null : String(item.value_json),
          origin_device_id: String(item.origin_device_id),
          created_at: "2026-12-21T00:00:00.000Z",
        };
        const duplicate = rows.some(
          (existing) =>
            existing.user_id === row.user_id &&
            existing.hlc === row.hlc &&
            existing.table_name === row.table_name &&
            existing.row_id === row.row_id &&
            existing.column_name === row.column_name,
        );
        if (duplicate) continue;
        rows.push(row);
        inserted.push(row);
      }
      return jsonResponse(inserted);
    }

    if (path.startsWith("/rest/v1/sync_changes") && (method === "PATCH" || method === "DELETE")) {
      return jsonResponse({ message: "sync_changes is append-only" }, 403);
    }

    const storageMatch = /^\/storage\/v1\/object\/pita-media\/([^/]+)\/([0-9a-f]{64})$/.exec(
      parsedUrl.pathname,
    );
    if (storageMatch) {
      const subject = requireUser();
      if (!subject) return jsonResponse({ message: "JWT required" }, 401);
      const owner = decodeURIComponent(storageMatch[1]!);
      const sha = storageMatch[2]!;
      if (owner !== subject) return jsonResponse({ message: "Object not found" }, 404);
      const objectKey = `${owner}/${sha}`;
      if (method === "HEAD") {
        return objects.has(objectKey)
          ? new Response(null, { status: 200 })
          : new Response(null, { status: 404 });
      }
      if (method === "POST") {
        if (!headers.get("content-type")?.startsWith("image/")) {
          return jsonResponse({ message: "MIME type not allowed" }, 400);
        }
        objects.set(objectKey, new Uint8Array(readBytes(init?.body)));
        return jsonResponse({ Key: objectKey });
      }
      if (method === "GET") {
        const stored = objects.get(objectKey);
        if (!stored) return new Response(null, { status: 404 });
        return new Response(Buffer.from(stored), { status: 200 });
      }
    }

    return jsonResponse({ message: `Unexpected mock route: ${method} ${path}` }, 500);
  }) as typeof fetch;

  return {
    fetchImpl,
    rows,
    objects,
    calls,
    issueSession: () => {
      if (!accessToken) issueSession();
      return { accessToken, refreshToken };
    },
  };
}

async function signIn(fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`${PROJECT_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  expect(response.ok).toBe(true);
  const payload = (await response.json()) as { access_token: string };
  expect(payload.access_token).toBeTruthy();
  return payload.access_token;
}

function makeChange(
  hlc: string,
  rowId: string,
  columnName: string,
  origin: string,
  value: unknown,
): HlcChange {
  return {
    hlc,
    table_name: "transactions",
    row_id: rowId,
    column_name: columnName,
    value_json: JSON.stringify(value),
    origin_device_id: origin,
    applied_locally: 1,
  };
}

describe("mock Supabase auth and relay", () => {
  it("signs in with mocked auth responses and rejects bad credentials", async () => {
    const mock = createMockSupabase();
    const bad = await mock.fetchImpl(`${PROJECT_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: "wrong-password" }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error_description: "Invalid login credentials" });

    const token = await signIn(mock.fetchImpl);
    expect(token.split(".")).toHaveLength(3);
    expect(mock.issueSession().accessToken).toBe(token);

    const refreshed = await mock.fetchImpl(`${PROJECT_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: mock.issueSession().refreshToken }),
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };
    expect(next.access_token).not.toBe(token);
  });

  it("handles encrypted push/pull and receipt media between two devices", async () => {
    const mock = createMockSupabase();
    const token = await signIn(mock.fetchImpl);
    // Lower iteration count keeps the mock suite fast; the production default
    // is covered by the E2EE vector tests.
    const keyHex = deriveSyncKeyHex(PASSPHRASE, PROJECT_URL, 1000);
    const mobileRelay = createSupabaseCloudRelay({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      userAccessToken: token,
      fetchImpl: mock.fetchImpl,
      e2ee: createCloudE2ee(keyHex),
    });
    const desktopRelay = createSupabaseCloudRelay({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      userAccessToken: token,
      fetchImpl: mock.fetchImpl,
      e2ee: createCloudE2ee(keyHex),
    });

    expect(await mobileRelay.testConnection()).toMatchObject({ ok: true });
    expect(await desktopRelay.testConnection()).toMatchObject({ ok: true });

    const baseMs = Date.now();
    const mobileChange = makeChange(
      formatHlc(baseMs, 0, "mobile-device"),
      "0193c9f2-a1b4-7c3d-8e9f-000000000001",
      "notes",
      "mobile-device",
      "mobile secret note",
    );
    const mobileMedia = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const mobileSha = sha256HexBytes(mobileMedia);

    const pushedMobile = await mobileRelay.pushChanges({
      changes: [mobileChange],
      origin_device_id: "mobile-device",
    });
    expect(pushedMobile.accepted_count).toBe(1);
    await mobileRelay.putMedia(mobileSha, mobileMedia, "image/png");

    // Stored rows and media must be sealed, not plaintext.
    expect(mock.rows).toHaveLength(1);
    expect(mock.rows[0]?.value_json).toMatch(new RegExp(`^${E2EE_ENVELOPE_PREFIX}`));
    expect(mock.rows[0]?.value_json).not.toContain("mobile secret note");
    const storedMobileMedia = mock.objects.get(`${USER_ID}/${mobileSha}`);
    expect(storedMobileMedia?.slice(0, E2EE_MEDIA_MAGIC.length)).toEqual(E2EE_MEDIA_MAGIC);
    expect(storedMobileMedia).not.toEqual(mobileMedia);

    // Desktop pulls and decrypts the mobile change and receipt media.
    const desktopPull = await desktopRelay.pullChanges({ since_hlc: null, limit: 50 });
    expect(desktopPull.changes).toHaveLength(1);
    expect(desktopPull.changes[0]).toMatchObject({
      hlc: mobileChange.hlc,
      row_id: mobileChange.row_id,
      column_name: "notes",
      value_json: mobileChange.value_json,
      origin_device_id: "mobile-device",
      applied_locally: 0,
    });
    expect(await desktopRelay.hasMedia(mobileSha)).toBe(true);
    expect(await desktopRelay.getMedia(mobileSha)).toEqual(mobileMedia);

    // Desktop pushes its own encrypted change and media.
    const desktopChange = makeChange(
      formatHlc(baseMs + 1000, 0, "desktop-device"),
      "0193c9f2-a1b4-7c3d-8e9f-000000000002",
      "notes",
      "desktop-device",
      "desktop secret note",
    );
    const desktopMedia = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6]);
    const desktopSha = sha256HexBytes(desktopMedia);
    const pushedDesktop = await desktopRelay.pushChanges({
      changes: [desktopChange],
      origin_device_id: "desktop-device",
    });
    expect(pushedDesktop.accepted_count).toBe(1);
    await desktopRelay.putMedia(desktopSha, desktopMedia, "image/png");

    expect(mock.rows[1]?.value_json).toMatch(new RegExp(`^${E2EE_ENVELOPE_PREFIX}`));
    expect(mock.rows[1]?.value_json).not.toContain("desktop secret note");
    expect(mock.objects.get(`${USER_ID}/${desktopSha}`)?.slice(0, E2EE_MEDIA_MAGIC.length)).toEqual(
      E2EE_MEDIA_MAGIC,
    );

    // Mobile pulls only the newer desktop change and decrypts it and its media.
    const mobilePull = await mobileRelay.pullChanges({
      since_hlc: mobileChange.hlc,
      limit: 50,
    });
    expect(mobilePull.changes).toHaveLength(1);
    expect(mobilePull.changes[0]).toMatchObject({
      hlc: desktopChange.hlc,
      row_id: desktopChange.row_id,
      value_json: desktopChange.value_json,
      origin_device_id: "desktop-device",
    });
    expect(await mobileRelay.getMedia(desktopSha)).toEqual(desktopMedia);

    // Every REST and Storage call kept the publishable key on apikey and the
    // user JWT on Authorization, never the publishable key as Bearer.
    const apiCalls = mock.calls.filter(
      (call) => call.url.includes("/rest/v1/") || call.url.includes("/storage/v1/"),
    );
    expect(apiCalls.length).toBeGreaterThan(0);
    for (const call of apiCalls) {
      expect(call.headers.apikey).toBe(PUBLISHABLE_KEY);
      expect(call.headers.authorization).toBe(`Bearer ${token}`);
    }
  });

  it("rejects unauthenticated access, wrong keys and append-only writes", async () => {
    const mock = createMockSupabase();
    const token = await signIn(mock.fetchImpl);
    const keyHex = deriveSyncKeyHex(PASSPHRASE, PROJECT_URL, 1000);

    const anonymousRelay = createSupabaseCloudRelay({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      fetchImpl: mock.fetchImpl,
    });
    await expect(
      anonymousRelay.pullChanges({ since_hlc: null, limit: 1 }),
    ).rejects.toMatchObject({ code: "auth" });

    const change = makeChange(
      formatHlc(Date.now(), 1, "mobile-device"),
      "0193c9f2-a1b4-7c3d-8e9f-000000000003",
      "notes",
      "mobile-device",
      "secret",
    );
    const relay = createSupabaseCloudRelay({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      userAccessToken: token,
      fetchImpl: mock.fetchImpl,
      e2ee: createCloudE2ee(keyHex),
    });
    await relay.pushChanges({ changes: [change], origin_device_id: "mobile-device" });

    const wrongKeyRelay = createSupabaseCloudRelay({
      projectUrl: PROJECT_URL,
      publishableKey: PUBLISHABLE_KEY,
      userAccessToken: token,
      fetchImpl: mock.fetchImpl,
      e2ee: createCloudE2ee("f".repeat(64)),
    });
    await expect(
      wrongKeyRelay.pullChanges({ since_hlc: null, limit: 50 }),
    ).rejects.toBeInstanceOf(CloudRelayError);
    await expect(
      wrongKeyRelay.pullChanges({ since_hlc: null, limit: 50 }),
    ).rejects.toMatchObject({ code: "decryption" });

    const patch = await mock.fetchImpl(
      `${PROJECT_URL}/rest/v1/sync_changes?hlc=eq.${encodeURIComponent(change.hlc)}`,
      {
        method: "PATCH",
        headers: {
          apikey: PUBLISHABLE_KEY,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ value_json: JSON.stringify("tampered") }),
      },
    );
    expect(patch.status).toBe(403);
    const remove = await mock.fetchImpl(
      `${PROJECT_URL}/rest/v1/sync_changes?hlc=eq.${encodeURIComponent(change.hlc)}`,
      {
        method: "DELETE",
        headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
      },
    );
    expect(remove.status).toBe(403);

    // A row for another user cannot be forged through the mock RLS check.
    const forged = await mock.fetchImpl(`${PROJECT_URL}/rest/v1/sync_changes`, {
      method: "POST",
      headers: {
        apikey: PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        user_id: OTHER_USER_ID,
        hlc: formatHlc(Date.now(), 2, "attacker"),
        table_name: "transactions",
        row_id: "0193c9f2-a1b4-7c3d-8e9f-000000000004",
        column_name: "notes",
        value_json: JSON.stringify("forged"),
        origin_device_id: "attacker",
      }),
    });
    expect(forged.status).toBe(403);
  });
});
