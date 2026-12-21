import * as Crypto from "expo-crypto";
import { createCloudE2ee, createSupabaseCloudRelay, type CloudRelayProvider } from "@pita/sync-core";
import { assertValidSupabaseCredentials, type SupabaseRuntimeCredentials } from "../lib/supabase";

export interface MobileSupabaseRelayCredentials extends SupabaseRuntimeCredentials {
  /** 64-char hex AES-256 key derived from the user's sync passphrase. */
  e2eeKeyHex?: string | null;
}

/**
 * Build the optional BYO Supabase relay with the strict publishable-key guard
 * and client-side AES-256-GCM encryption. Rejects sb_secret_... and
 * service_role keys before any network request.
 */
export function createMobileSupabaseRelay(
  credentials: MobileSupabaseRelayCredentials,
): CloudRelayProvider {
  const valid = assertValidSupabaseCredentials(credentials);
  const e2ee = credentials.e2eeKeyHex
    ? createCloudE2ee(credentials.e2eeKeyHex, {
        randomBytes: (length) => Crypto.getRandomBytes(length),
      })
    : null;
  return createSupabaseCloudRelay({
    projectUrl: valid.projectUrl,
    publishableKey: valid.publishableKey,
    userAccessToken: valid.userAccessToken,
    e2ee,
  });
}
