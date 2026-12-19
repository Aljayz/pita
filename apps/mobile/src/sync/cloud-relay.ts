import { createSupabaseCloudRelay, type CloudRelayProvider } from "@pita/sync-core";
import { assertValidSupabaseCredentials, type SupabaseRuntimeCredentials } from "../lib/supabase";

/**
 * Build the optional BYO Supabase relay with the strict publishable-key guard.
 * Rejects sb_secret_... and service_role keys before any network request.
 */
export function createMobileSupabaseRelay(credentials: SupabaseRuntimeCredentials): CloudRelayProvider {
  const valid = assertValidSupabaseCredentials(credentials);
  return createSupabaseCloudRelay({
    projectUrl: valid.projectUrl,
    publishableKey: valid.publishableKey,
    userAccessToken: valid.userAccessToken,
  });
}
