import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSupabaseCloudRelay, formatHlc, type HlcChange } from "../src";

/**
 * Live BYO Supabase verification.
 *
 * Run against your own project after applying supabase/setup.sql:
 *   PITA_SUPABASE_URL=https://<project-ref>.supabase.co \
 *   PITA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_... \
 *   PITA_SUPABASE_EMAIL=you@example.com \
 *   PITA_SUPABASE_PASSWORD=... \
 *   pnpm --filter @pita/sync-core test:live-supabase
 *
 * Or pass PITA_SUPABASE_ACCESS_TOKEN instead of email/password.
 * This test appends rows to sync_changes; the table is append-only, so test
 * rows remain in the project (they use a unique test device id and HLCs).
 */

const projectUrl = process.env.PITA_SUPABASE_URL?.trim() ?? "";
const publishableKey = process.env.PITA_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
const accessTokenEnv = process.env.PITA_SUPABASE_ACCESS_TOKEN?.trim() ?? "";
const email = process.env.PITA_SUPABASE_EMAIL?.trim() ?? "";
const password = process.env.PITA_SUPABASE_PASSWORD ?? "";
const hasAuth = Boolean(accessTokenEnv || (email && password));
const liveEnabled = Boolean(projectUrl && publishableKey && hasAuth);

function baseUrl(): string {
  return projectUrl.replace(/\/+$/, "");
}

async function getAccessToken(): Promise<string> {
  if (accessTokenEnv) return accessTokenEnv;
  const response = await fetch(`${baseUrl()}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: publishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    throw new Error(`Supabase sign-in failed with HTTP ${response.status}: ${await response.text()}`);
  }
  const payload = (await response.json()) as { access_token?: unknown };
  if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
    throw new Error("Supabase sign-in response is missing access_token.");
  }
  return payload.access_token;
}

function tokenSubject(token: string): string {
  const part = token.split(".")[1];
  if (!part) throw new Error("Access token is not a JWT.");
  const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { sub?: unknown };
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new Error("Access token JWT has no sub claim.");
  }
  return payload.sub;
}

function testDeviceId(): string {
  return `live-test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeChange(
  hlc: string,
  rowId: string,
  columnName: string,
  origin: string,
): HlcChange {
  return {
    hlc,
    table_name: "transactions",
    row_id: rowId,
    column_name: columnName,
    value_json: JSON.stringify(`live-supabase-${rowId}-${columnName}`),
    origin_device_id: origin,
    applied_locally: 1,
  };
}

describe.skipIf(!liveEnabled)("live BYO Supabase relay", () => {
  it("hard-blocks secret keys before any network call", () => {
    expect(() =>
      createSupabaseCloudRelay({
        projectUrl,
        publishableKey: "sb_secret_this_must_never_be_used",
      }),
    ).toThrow(/secret keys/i);
  });

  it("validates the publishable key, enforces RLS and keeps sync_changes append-only", async () => {
    const token = await getAccessToken();
    const base = baseUrl();
    const relay = createSupabaseCloudRelay({ projectUrl, publishableKey, userAccessToken: token });

    const health = await fetch(`${base}/auth/v1/health`, {
      method: "GET",
      headers: { apikey: publishableKey },
    });
    expect(health.ok).toBe(true);
    expect(await relay.testConnection()).toMatchObject({ ok: true });

    // RPC execute is granted only to authenticated; a publishable key without
    // a user JWT must be rejected (no anon access to sync_changes).
    const anonRelay = createSupabaseCloudRelay({ projectUrl, publishableKey });
    await expect(
      anonRelay.pullChanges({ since_hlc: null, limit: 1 }),
    ).rejects.toMatchObject({ code: "auth" });

    // RLS select only exposes rows where auth.uid() = user_id.
    const subject = tokenSubject(token);
    const otherRows = await fetch(
      `${base}/rest/v1/sync_changes?select=user_id&user_id=neq.${encodeURIComponent(subject)}&limit=5`,
      {
        method: "GET",
        headers: { apikey: publishableKey, Authorization: `Bearer ${token}` },
      },
    );
    expect(otherRows.ok).toBe(true);
    expect(await otherRows.json()).toEqual([]);

    // Inserting a row for a different user_id must be rejected by the RLS
    // WITH CHECK policy.
    const origin = testDeviceId();
    const now = Date.now();
    const forged = await fetch(`${base}/rest/v1/sync_changes`, {
      method: "POST",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        user_id: randomUUID(),
        hlc: formatHlc(now, 0, origin),
        table_name: "transactions",
        row_id: randomUUID(),
        column_name: "notes",
        value_json: JSON.stringify("forged"),
        origin_device_id: origin,
      }),
    });
    expect(forged.ok).toBe(false);
    expect([401, 403]).toContain(forged.status);

    // A legitimate push succeeds, then UPDATE and DELETE must fail because the
    // table is append-only (no update/delete grants or policies).
    const rowId = randomUUID();
    const hlc = formatHlc(now, 1, origin);
    const pushed = await relay.pushChanges({
      changes: [makeChange(hlc, rowId, "notes", origin)],
      origin_device_id: origin,
    });
    expect(pushed.accepted_count).toBe(1);

    const patch = await fetch(
      `${base}/rest/v1/sync_changes?hlc=eq.${encodeURIComponent(hlc)}&row_id=eq.${encodeURIComponent(rowId)}`,
      {
        method: "PATCH",
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: JSON.stringify({ value_json: JSON.stringify("tampered") }),
      },
    );
    expect(patch.ok).toBe(false);
    expect([401, 403]).toContain(patch.status);

    const remove = await fetch(
      `${base}/rest/v1/sync_changes?hlc=eq.${encodeURIComponent(hlc)}&row_id=eq.${encodeURIComponent(rowId)}`,
      {
        method: "DELETE",
        headers: { apikey: publishableKey, Authorization: `Bearer ${token}` },
      },
    );
    expect(remove.ok).toBe(false);
    expect([401, 403]).toContain(remove.status);
  });

  it("pages pull_sync_changes without skipping shared-HLC boundary rows", async () => {
    const token = await getAccessToken();
    const relay = createSupabaseCloudRelay({ projectUrl, publishableKey, userAccessToken: token });
    const origin = testDeviceId();
    const baseMs = Date.now();
    const boundaryHlc = formatHlc(baseMs - 1, 0xffff, "zzzzzz");

    const rows: HlcChange[] = [];
    const rowIds = new Set<string>();
    for (let index = 0; index < 5; index += 1) {
      const rowId = randomUUID();
      rowIds.add(rowId);
      rows.push(makeChange(formatHlc(baseMs, index, origin), rowId, "notes", origin));
    }
    // Two field deltas share one HLC; a limit that lands on this group must
    // return the whole group so the strict `hlc > since` cursor skips none.
    const sharedRowA = randomUUID();
    const sharedRowB = randomUUID();
    rowIds.add(sharedRowA);
    rowIds.add(sharedRowB);
    const sharedHlc = formatHlc(baseMs, 5, origin);
    rows.push(makeChange(sharedHlc, sharedRowA, "notes", origin));
    rows.push(makeChange(sharedHlc, sharedRowB, "notes", origin));

    const pushed = await relay.pushChanges({ changes: rows, origin_device_id: origin });
    expect(pushed.accepted_count).toBe(rows.length);

    const collected: HlcChange[] = [];
    const keys = new Set<string>();
    let duplicates = 0;
    let since = boundaryHlc;
    let pages = 0;
    let sawMore = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const page = await relay.pullChanges({ since_hlc: since, limit: 2 });
      pages += 1;
      for (const change of page.changes) {
        const key = `${change.hlc}|${change.table_name}|${change.row_id}|${change.column_name}`;
        if (keys.has(key)) duplicates += 1;
        keys.add(key);
        if (rowIds.has(change.row_id) && change.origin_device_id === origin) {
          collected.push(change);
        }
      }
      if (page.changes.length === 0) break;
      const lastHlc = page.changes[page.changes.length - 1]!.hlc;
      if (lastHlc === since) throw new Error("Pagination cursor did not advance.");
      since = lastHlc;
      if (!page.has_more) break;
      sawMore = true;
    }

    expect(duplicates).toBe(0);
    expect(sawMore).toBe(true);
    expect(pages).toBeGreaterThan(1);
    const collectedIds = new Set(collected.map((change) => change.row_id));
    expect(collectedIds.size).toBe(rows.length);
    for (const rowId of rowIds) expect(collectedIds.has(rowId)).toBe(true);
    expect(collected.filter((change) => change.hlc === sharedHlc).length).toBe(2);
  });
});
