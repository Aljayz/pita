//! Optional Bring-Your-Own-Supabase cloud relay for the desktop app.
//!
//! Mirrors the mobile cloud transport: publishable key only on `apikey`, the
//! signed-in Supabase Auth JWT on `Authorization`, and AES-256-GCM client-side
//! encryption for all delta values and receipt media. Credentials, session
//! tokens and the derived encryption key live only in the Stronghold vault.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use pbkdf2::pbkdf2_hmac;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Client, Method, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{Emitter, State};

use crate::db;
use crate::keystore;
use crate::sync_server::AppState;

const CREDENTIALS_RECORD: &[u8] = b"cloud-supabase-credentials";
const SESSION_RECORD: &[u8] = b"cloud-supabase-session";
const E2EE_KEY_RECORD: &[u8] = b"cloud-e2ee-key";

const E2EE_ENVELOPE_PREFIX: &str = "pita-e2ee:v1:";
const E2EE_MEDIA_MAGIC: &[u8] = b"PITAE2EE1";
const E2EE_ITERATIONS: u32 = 600_000;
const E2EE_NONCE_BYTES: usize = 12;
const PULL_LIMIT: u32 = 500;
const MAX_PAGES: u32 = 1000;
const MEDIA_BUCKET: &str = "pita-media";
static CLOUD_SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CloudCredentials {
    project_url: String,
    publishable_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CloudSession {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    email: Option<String>,
    user_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub project_url: Option<String>,
    pub publishable_key_masked: Option<String>,
    pub signed_in: bool,
    pub email: Option<String>,
    pub e2ee_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAuthResult {
    pub signed_in: bool,
    pub email: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncSummary {
    pub peer_key: String,
    pub pull_received: usize,
    pub conflicts_resolved: usize,
    pub pushed_changes: usize,
    pub media_uploaded: usize,
    pub media_downloaded: usize,
    pub media_already_present: usize,
    pub media_errors: Vec<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn now_secs() -> i64 {
    now_ms() / 1000
}

fn validate_project_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if !trimmed.starts_with("https://") {
        return Err("Project URL must start with https://".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Supabase project URL is invalid.".to_string())?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(
            "Enter only the Supabase project base URL, e.g. https://<project-ref>.supabase.co"
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn validate_publishable_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Err("Paste your Supabase publishable key (starts with sb_publishable_).".to_string());
    }
    if key.starts_with("sb_secret_") {
        return Err(
            "Supabase secret keys (sb_secret_...) are not allowed. Use your sb_publishable_... key."
                .to_string(),
        );
    }
    if key.to_ascii_lowercase().contains("service_role") {
        return Err(
            "Supabase service_role keys are not allowed. Use your sb_publishable_... key."
                .to_string(),
        );
    }
    let suffix = key.strip_prefix("sb_publishable_").unwrap_or("");
    if suffix.len() < 8
        || !suffix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err("Only publishable keys that start with sb_publishable_ are accepted.".to_string());
    }
    Ok(key.to_string())
}

fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 20 {
        return "sb_publishable_...".to_string();
    }
    let prefix: String = chars[..20].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
}

fn load_credentials(state: &AppState) -> Result<Option<CloudCredentials>, String> {
    let Some(raw) = keystore::get_vault_record(&state.data_dir, &state.device_id, CREDENTIALS_RECORD)?
    else {
        return Ok(None);
    };
    let parsed: CloudCredentials =
        serde_json::from_str(&raw).map_err(|_| "Stored Supabase credentials are invalid.".to_string())?;
    Ok(Some(parsed))
}

fn save_credentials(state: &AppState, credentials: &CloudCredentials) -> Result<(), String> {
    let raw = serde_json::to_string(credentials).map_err(|error| error.to_string())?;
    keystore::set_vault_record(&state.data_dir, &state.device_id, CREDENTIALS_RECORD, &raw)
}

fn load_session(state: &AppState) -> Result<Option<CloudSession>, String> {
    let Some(raw) = keystore::get_vault_record(&state.data_dir, &state.device_id, SESSION_RECORD)?
    else {
        return Ok(None);
    };
    let parsed: CloudSession =
        serde_json::from_str(&raw).map_err(|_| "Stored Supabase session is invalid.".to_string())?;
    Ok(Some(parsed))
}

fn save_session(state: &AppState, session: &CloudSession) -> Result<(), String> {
    let raw = serde_json::to_string(session).map_err(|error| error.to_string())?;
    keystore::set_vault_record(&state.data_dir, &state.device_id, SESSION_RECORD, &raw)
}

fn clear_session(state: &AppState) -> Result<(), String> {
    keystore::set_vault_record(&state.data_dir, &state.device_id, SESSION_RECORD, "")
}

fn load_e2ee_key(state: &AppState) -> Result<Option<String>, String> {
    let Some(hex_key) = keystore::get_vault_record(&state.data_dir, &state.device_id, E2EE_KEY_RECORD)?
    else {
        return Ok(None);
    };
    let normalized = hex_key.trim().to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
        return Err("Stored cloud encryption key is invalid.".to_string());
    }
    Ok(Some(normalized))
}

fn save_e2ee_key(state: &AppState, key_hex: &str) -> Result<(), String> {
    keystore::set_vault_record(&state.data_dir, &state.device_id, E2EE_KEY_RECORD, key_hex)
}

fn clear_e2ee_key(state: &AppState) -> Result<(), String> {
    keystore::set_vault_record(&state.data_dir, &state.device_id, E2EE_KEY_RECORD, "")
}

// ---------------------------------------------------------------------------
// Client-side encryption (must match packages/sync-core/src/e2ee.ts)
// ---------------------------------------------------------------------------

fn validate_passphrase(passphrase: &str) -> Result<(), String> {
    if passphrase.chars().count() < 12 {
        return Err("Sync passphrase must be at least 12 characters.".to_string());
    }
    if passphrase.chars().count() > 256 {
        return Err("Sync passphrase must be at most 256 characters.".to_string());
    }
    Ok(())
}

fn derive_sync_key_hex(passphrase: &str, project_url: &str) -> Result<String, String> {
    validate_passphrase(passphrase)?;
    let normalized_url = project_url.trim().trim_end_matches('/');
    if normalized_url.is_empty() {
        return Err("Supabase project URL is required to derive the sync key.".to_string());
    }
    let salt = format!("{E2EE_ENVELOPE_PREFIX}{normalized_url}");
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(
        passphrase.as_bytes(),
        salt.as_bytes(),
        E2EE_ITERATIONS,
        &mut key,
    );
    Ok(hex::encode(key))
}

fn key_bytes(key_hex: &str) -> Result<[u8; 32], String> {
    let decoded = hex::decode(key_hex).map_err(|_| "Cloud encryption key is invalid.".to_string())?;
    if decoded.len() != 32 {
        return Err("Cloud encryption key must be 32 bytes.".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&decoded);
    Ok(out)
}

fn change_aad(hlc: &str, table: &str, row_id: &str, column: &str) -> String {
    format!("{E2EE_ENVELOPE_PREFIX}change|{hlc}|{table}|{row_id}|{column}")
}

fn media_aad(sha256: &str) -> String {
    format!("{E2EE_ENVELOPE_PREFIX}media|{sha256}")
}

fn encrypt_string_with_nonce(
    key_hex: &str,
    plaintext: &str,
    aad: &str,
    nonce_bytes: [u8; E2EE_NONCE_BYTES],
) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(&key_bytes(key_hex)?)
        .map_err(|_| "Cloud encryption key is invalid.".to_string())?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_bytes(),
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "Could not encrypt cloud payload.".to_string())?;
    let mut combined = Vec::with_capacity(E2EE_NONCE_BYTES + ciphertext.len());
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(format!(
        "{E2EE_ENVELOPE_PREFIX}{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(combined)
    ))
}

fn encrypt_string(key_hex: &str, plaintext: &str, aad: &str) -> Result<String, String> {
    let mut nonce = [0u8; E2EE_NONCE_BYTES];
    getrandom::fill(&mut nonce).map_err(|error| format!("failed to generate nonce: {error}"))?;
    encrypt_string_with_nonce(key_hex, plaintext, aad, nonce)
}

fn decrypt_string(key_hex: &str, envelope: &str, aad: &str) -> Result<String, String> {
    let encoded = envelope
        .strip_prefix(E2EE_ENVELOPE_PREFIX)
        .ok_or_else(|| "Value is not an encrypted cloud envelope.".to_string())?;
    let combined = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| "Encrypted value has invalid base64url encoding.".to_string())?;
    if combined.len() < E2EE_NONCE_BYTES + 16 {
        return Err("Encrypted value is too short.".to_string());
    }
    let cipher = Aes256Gcm::new_from_slice(&key_bytes(key_hex)?)
        .map_err(|_| "Cloud encryption key is invalid.".to_string())?;
    let nonce = Nonce::from_slice(&combined[..E2EE_NONCE_BYTES]);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: &combined[E2EE_NONCE_BYTES..],
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "Could not decrypt payload. Check the sync passphrase and key.".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "Decrypted value is not valid UTF-8.".to_string())
}

fn encrypt_change_value(
    key_hex: &str,
    value_json: Option<&str>,
    hlc: &str,
    table: &str,
    row_id: &str,
    column: &str,
) -> Result<String, String> {
    encrypt_string(
        key_hex,
        value_json.unwrap_or("null"),
        &change_aad(hlc, table, row_id, column),
    )
}

fn decrypt_change_value(
    key_hex: &str,
    value_json: Option<String>,
    hlc: &str,
    table: &str,
    row_id: &str,
    column: &str,
) -> Result<Option<String>, String> {
    let Some(value) = value_json else {
        return Ok(None);
    };
    if !value.starts_with(E2EE_ENVELOPE_PREFIX) {
        // Legacy plaintext rows uploaded before encryption are kept readable.
        return Ok(Some(value));
    }
    let plaintext = decrypt_string(key_hex, &value, &change_aad(hlc, table, row_id, column))?;
    if plaintext == "null" {
        Ok(None)
    } else {
        Ok(Some(plaintext))
    }
}

fn encrypt_media(key_hex: &str, bytes: &[u8], sha256: &str) -> Result<Vec<u8>, String> {
    let mut nonce = [0u8; E2EE_NONCE_BYTES];
    getrandom::fill(&mut nonce).map_err(|error| format!("failed to generate nonce: {error}"))?;
    let cipher = Aes256Gcm::new_from_slice(&key_bytes(key_hex)?)
        .map_err(|_| "Cloud encryption key is invalid.".to_string())?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: bytes,
                aad: media_aad(sha256).as_bytes(),
            },
        )
        .map_err(|_| "Could not encrypt receipt media.".to_string())?;
    let mut out = Vec::with_capacity(E2EE_MEDIA_MAGIC.len() + E2EE_NONCE_BYTES + ciphertext.len());
    out.extend_from_slice(E2EE_MEDIA_MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn decrypt_media(key_hex: &str, sealed: &[u8], sha256: &str) -> Result<Vec<u8>, String> {
    if sealed.len() < E2EE_MEDIA_MAGIC.len() + E2EE_NONCE_BYTES + 16
        || &sealed[..E2EE_MEDIA_MAGIC.len()] != E2EE_MEDIA_MAGIC
    {
        return Err("Encrypted receipt media has an invalid header.".to_string());
    }
    let nonce_start = E2EE_MEDIA_MAGIC.len();
    let ciphertext_start = nonce_start + E2EE_NONCE_BYTES;
    let cipher = Aes256Gcm::new_from_slice(&key_bytes(key_hex)?)
        .map_err(|_| "Cloud encryption key is invalid.".to_string())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&sealed[nonce_start..ciphertext_start]),
            Payload {
                msg: &sealed[ciphertext_start..],
                aad: media_aad(sha256).as_bytes(),
            },
        )
        .map_err(|_| "Could not decrypt receipt media. Check the sync passphrase and key.".to_string())?;
    let digest = hex::encode(Sha256::digest(&plaintext));
    if digest != sha256 {
        return Err("Decrypted receipt media failed its SHA-256 check.".to_string());
    }
    Ok(plaintext)
}

// ---------------------------------------------------------------------------
// Supabase HTTP helpers
// ---------------------------------------------------------------------------

fn decode_jwt_sub(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload))
        .ok()?;
    let parsed: Value = serde_json::from_slice(&decoded).ok()?;
    parsed
        .get("sub")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn default_peer_key(project_url: &str) -> String {
    if let Ok(url) = reqwest::Url::parse(project_url) {
        if let Some(host) = url.host_str() {
            if let Some(label) = host.strip_suffix(".supabase.co") {
                if !label.is_empty() {
                    return format!("supabase:{}", label.to_ascii_lowercase());
                }
            }
            let slug: String = host
                .to_ascii_lowercase()
                .chars()
                .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '-' })
                .collect::<String>()
                .trim_matches('-')
                .chars()
                .take(64)
                .collect();
            return format!("supabase:{}", if slug.is_empty() { "custom".to_string() } else { slug });
        }
    }
    "supabase:custom".to_string()
}

async fn response_error(response: Response, context: &str) -> String {
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|value| {
            ["error_description", "msg", "message", "error"]
                .iter()
                .find_map(|key| value.get(*key).and_then(Value::as_str).map(str::to_string))
        })
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
    format!("{context}: {detail}")
}

fn session_from_auth_payload(payload: &Value, fallback_email: Option<&str>) -> Result<CloudSession, String> {
    let access_token = payload
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| "Supabase did not return a session. Check your email confirmation.".to_string())?
        .to_string();
    let refresh_token = payload
        .get("refresh_token")
        .and_then(Value::as_str)
        .ok_or_else(|| "Supabase did not return a refresh token.".to_string())?
        .to_string();
    let expires_in = payload.get("expires_in").and_then(Value::as_i64).unwrap_or(3600);
    let user = payload.get("user");
    let email = user
        .and_then(|value| value.get("email"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| fallback_email.map(str::to_string));
    let user_id = user
        .and_then(|value| value.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| decode_jwt_sub(&access_token))
        .ok_or_else(|| "Supabase session is missing a user id.".to_string())?;
    Ok(CloudSession {
        access_token,
        refresh_token,
        expires_at: now_secs() + expires_in,
        email,
        user_id,
    })
}

async fn refresh_session(
    client: &Client,
    credentials: &CloudCredentials,
    session: &CloudSession,
) -> Result<CloudSession, String> {
    let url = format!(
        "{}/auth/v1/token?grant_type=refresh_token",
        credentials.project_url
    );
    let response = client
        .post(url)
        .header("apikey", &credentials.publishable_key)
        .json(&json!({ "refresh_token": session.refresh_token }))
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase: {error}"))?;
    if !response.status().is_success() {
        return Err(response_error(response, "Supabase session refresh failed").await);
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("Supabase returned invalid JSON: {error}"))?;
    session_from_auth_payload(&payload, session.email.as_deref())
}

async fn ensure_fresh_session(
    client: &Client,
    state: &AppState,
    credentials: &CloudCredentials,
) -> Result<CloudSession, String> {
    let Some(session) = load_session(state)? else {
        return Err("Sign in to your Supabase account before using cloud sync.".to_string());
    };
    if session.expires_at > now_secs() + 60 {
        return Ok(session);
    }
    let refreshed = refresh_session(client, credentials, &session).await.map_err(|error| {
        let _ = clear_session(state);
        format!("{error}. Sign in again.")
    })?;
    save_session(state, &refreshed)?;
    Ok(refreshed)
}

async fn api_json(
    client: &Client,
    method: Method,
    url: &str,
    credentials: &CloudCredentials,
    access_token: Option<&str>,
    body: Option<&Value>,
) -> Result<Value, String> {
    let mut request = client.request(method, url).header("apikey", &credentials.publishable_key);
    if let Some(token) = access_token {
        request = request.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase: {error}"))?;
    if !response.status().is_success() {
        return Err(response_error(response, "Supabase request failed").await);
    }
    response
        .json()
        .await
        .map_err(|error| format!("Supabase returned invalid JSON: {error}"))
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

pub fn cloud_status_for(state: &AppState) -> Result<CloudStatus, String> {
    let credentials = load_credentials(state)?;
    let session = load_session(state)?;
    let e2ee = load_e2ee_key(state)?;
    Ok(CloudStatus {
        project_url: credentials.as_ref().map(|value| value.project_url.clone()),
        publishable_key_masked: credentials
            .as_ref()
            .map(|value| mask_key(&value.publishable_key)),
        signed_in: session.is_some(),
        email: session.and_then(|value| value.email),
        e2ee_enabled: e2ee.is_some(),
    })
}

#[tauri::command]
pub fn cloud_status(state: State<'_, Arc<AppState>>) -> Result<CloudStatus, String> {
    cloud_status_for(state.inner())
}

#[tauri::command]
pub fn cloud_save_credentials(
    state: State<'_, Arc<AppState>>,
    project_url: String,
    publishable_key: String,
) -> Result<CloudStatus, String> {
    let app_state = state.inner();
    let validated_url = validate_project_url(&project_url)?;
    let validated_key = validate_publishable_key(&publishable_key)?;
    let previous = load_credentials(app_state)?;
    let changed = previous
        .as_ref()
        .map(|value| {
            value.project_url != validated_url || value.publishable_key != validated_key
        })
        .unwrap_or(true);
    if changed {
        clear_session(app_state)?;
        clear_e2ee_key(app_state)?;
    }
    save_credentials(
        app_state,
        &CloudCredentials {
            project_url: validated_url,
            publishable_key: validated_key,
        },
    )?;
    cloud_status_for(app_state)
}

#[tauri::command]
pub fn cloud_set_passphrase(
    state: State<'_, Arc<AppState>>,
    passphrase: String,
) -> Result<CloudStatus, String> {
    let app_state = state.inner();
    let credentials = load_credentials(app_state)?
        .ok_or_else(|| "Save your Supabase project address and publishable key first.".to_string())?;
    let key_hex = derive_sync_key_hex(&passphrase, &credentials.project_url)?;
    save_e2ee_key(app_state, &key_hex)?;
    cloud_status_for(app_state)
}

#[tauri::command]
pub async fn cloud_sign_in(
    state: State<'_, Arc<AppState>>,
    email: String,
    password: String,
) -> Result<CloudAuthResult, String> {
    let app_state = state.inner();
    let credentials = load_credentials(app_state)?
        .ok_or_else(|| "Save your Supabase project address and publishable key first.".to_string())?;
    let email = email.trim().to_ascii_lowercase();
    if email.is_empty() || password.is_empty() {
        return Err("Enter your Supabase email and password.".to_string());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let url = format!("{}/auth/v1/token?grant_type=password", credentials.project_url);
    let response = client
        .post(url)
        .header("apikey", &credentials.publishable_key)
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase: {error}"))?;
    if !response.status().is_success() {
        return Err(response_error(response, "Could not sign in to Supabase").await);
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("Supabase returned invalid JSON: {error}"))?;
    let session = session_from_auth_payload(&payload, Some(&email))?;
    save_session(app_state, &session)?;
    Ok(CloudAuthResult {
        signed_in: true,
        email: session.email.clone(),
        message: session
            .email
            .map(|value| format!("Signed in as {value}."))
            .unwrap_or_else(|| "Signed in to Supabase.".to_string()),
    })
}

#[tauri::command]
pub async fn cloud_sign_up(
    state: State<'_, Arc<AppState>>,
    email: String,
    password: String,
) -> Result<CloudAuthResult, String> {
    let app_state = state.inner();
    let credentials = load_credentials(app_state)?
        .ok_or_else(|| "Save your Supabase project address and publishable key first.".to_string())?;
    let email = email.trim().to_ascii_lowercase();
    if email.is_empty() || password.len() < 6 {
        return Err("Enter an email and a password of at least 6 characters.".to_string());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let url = format!("{}/auth/v1/signup", credentials.project_url);
    let response = client
        .post(url)
        .header("apikey", &credentials.publishable_key)
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase: {error}"))?;
    if !response.status().is_success() {
        return Err(response_error(response, "Could not create the Supabase account").await);
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("Supabase returned invalid JSON: {error}"))?;
    let has_access_token = payload.get("access_token").and_then(Value::as_str).is_some();
    if !has_access_token {
        return Ok(CloudAuthResult {
            signed_in: false,
            email: Some(email),
            message: "Account created. Check your email to confirm, then sign in.".to_string(),
        });
    }
    let session = session_from_auth_payload(&payload, Some(&email))?;
    save_session(app_state, &session)?;
    Ok(CloudAuthResult {
        signed_in: true,
        email: session.email.clone(),
        message: "Account created and signed in.".to_string(),
    })
}

#[tauri::command]
pub async fn cloud_sign_out(state: State<'_, Arc<AppState>>) -> Result<CloudStatus, String> {
    let app_state = state.inner();
    if let (Some(credentials), Some(session)) =
        (load_credentials(app_state)?, load_session(app_state)?)
    {
        if let Ok(client) = Client::builder().timeout(Duration::from_secs(10)).build() {
            let _ = client
                .post(format!("{}/auth/v1/logout", credentials.project_url))
                .header("apikey", &credentials.publishable_key)
                .header(AUTHORIZATION, format!("Bearer {}", session.access_token))
                .send()
                .await;
        }
    }
    clear_session(app_state)?;
    cloud_status_for(app_state)
}

#[tauri::command]
pub fn cloud_disconnect(state: State<'_, Arc<AppState>>) -> Result<CloudStatus, String> {
    let app_state = state.inner();
    keystore::set_vault_record(&app_state.data_dir, &app_state.device_id, CREDENTIALS_RECORD, "")?;
    clear_session(app_state)?;
    clear_e2ee_key(app_state)?;
    cloud_status_for(app_state)
}

fn media_local_path(state: &AppState, sha256: &str) -> PathBuf {
    state.media_dir.join(&sha256[0..2]).join(sha256)
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

async fn storage_head(
    client: &Client,
    credentials: &CloudCredentials,
    session: &CloudSession,
    object_path: &str,
) -> Result<bool, String> {
    let url = format!(
        "{}/storage/v1/object/{}",
        credentials.project_url, object_path
    );
    let response = client
        .request(Method::HEAD, url)
        .header("apikey", &credentials.publishable_key)
        .header(AUTHORIZATION, format!("Bearer {}", session.access_token))
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase Storage: {error}"))?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(false);
    }
    if response.status().is_success() {
        return Ok(true);
    }
    Err(response_error(response, "Supabase media check failed").await)
}

async fn storage_put(
    client: &Client,
    credentials: &CloudCredentials,
    session: &CloudSession,
    object_path: &str,
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let url = format!(
        "{}/storage/v1/object/{}",
        credentials.project_url, object_path
    );
    let response = client
        .post(url)
        .header("apikey", &credentials.publishable_key)
        .header(AUTHORIZATION, format!("Bearer {}", session.access_token))
        .header(CONTENT_TYPE, content_type)
        .header("x-upsert", "true")
        .body(bytes)
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase Storage: {error}"))?;
    if !response.status().is_success() {
        return Err(response_error(response, "Supabase media upload failed").await);
    }
    Ok(())
}

async fn storage_get(
    client: &Client,
    credentials: &CloudCredentials,
    session: &CloudSession,
    object_path: &str,
) -> Result<Option<Vec<u8>>, String> {
    let url = format!(
        "{}/storage/v1/object/{}",
        credentials.project_url, object_path
    );
    let response = client
        .get(url)
        .header("apikey", &credentials.publishable_key)
        .header(AUTHORIZATION, format!("Bearer {}", session.access_token))
        .send()
        .await
        .map_err(|error| format!("Could not reach Supabase Storage: {error}"))?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(response_error(response, "Supabase media download failed").await);
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Could not read Supabase media: {error}"))?;
    Ok(Some(bytes.to_vec()))
}

async fn sync_media(
    state: &AppState,
    client: &Client,
    credentials: &CloudCredentials,
    session: &CloudSession,
    e2ee_key: &str,
    summary: &mut CloudSyncSummary,
) -> Result<(), String> {
    let rows = {
        let guard = state
            .db
            .lock()
            .map_err(|_| "database lock poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Local database is locked.".to_string())?;
        db::list_receipt_media_rows(conn)?
    };
    let user_id = if session.user_id.is_empty() {
        decode_jwt_sub(&session.access_token)
            .ok_or_else(|| "Signed-in Supabase user id is missing.".to_string())?
    } else {
        session.user_id.clone()
    };
    for row in rows {
        if !valid_sha256(&row.sha256) {
            summary.media_errors.push(format!(
                "Receipt media id {} is invalid.",
                row.sha256.chars().take(12).collect::<String>()
            ));
            continue;
        }
        let object_path = format!("{MEDIA_BUCKET}/{user_id}/{}", row.sha256);
        let local_path = media_local_path(state, &row.sha256);
        match std::fs::read(&local_path) {
            Ok(bytes) => {
                let digest = hex::encode(Sha256::digest(&bytes));
                if digest != row.sha256 {
                    summary.media_errors.push(format!(
                        "Receipt photo {} failed its SHA-256 check.",
                        &row.sha256[..12]
                    ));
                    continue;
                }
                match storage_head(client, credentials, session, &object_path).await {
                    Ok(true) => {
                        summary.media_already_present += 1;
                    }
                    Ok(false) => {
                        let sealed = encrypt_media(e2ee_key, &bytes, &row.sha256)?;
                        match storage_put(
                            client,
                            credentials,
                            session,
                            &object_path,
                            sealed,
                            &row.mime_type,
                        )
                        .await
                        {
                            Ok(()) => summary.media_uploaded += 1,
                            Err(error) => summary.media_errors.push(error),
                        }
                    }
                    Err(error) => summary.media_errors.push(error),
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // Pull a receipt uploaded by another device when it is missing locally.
                match storage_get(client, credentials, session, &object_path).await {
                    Ok(Some(sealed)) => {
                        match decrypt_media(e2ee_key, &sealed, &row.sha256) {
                            Ok(plaintext) => {
                                if let Some(parent) = local_path.parent() {
                                    std::fs::create_dir_all(parent)
                                        .map_err(|error| error.to_string())?;
                                }
                                let temp_path = local_path
                                    .with_extension(format!("{}.tmp", std::process::id()));
                                std::fs::write(&temp_path, &plaintext)
                                    .map_err(|error| error.to_string())?;
                                std::fs::rename(&temp_path, &local_path)
                                    .map_err(|error| error.to_string())?;
                                summary.media_downloaded += 1;
                                if let Some(handle) = state.app_handle.get() {
                                    let _ = handle.emit(
                                        "pita-sync-applied",
                                        json!({ "acceptedChanges": 0, "appliedColumns": 0, "newRows": 0, "conflictsResolved": 0, "mediaDownloaded": 1 }),
                                    );
                                }
                            }
                            Err(error) => summary.media_errors.push(error),
                        }
                    }
                    Ok(None) => {}
                    Err(error) => summary.media_errors.push(error),
                }
            }
            Err(error) => summary.media_errors.push(format!(
                "Could not read receipt photo {}: {error}",
                &row.sha256[..12]
            )),
        }
    }
    Ok(())
}

async fn run_cloud_sync(state: &Arc<AppState>) -> Result<CloudSyncSummary, String> {
    let credentials = load_credentials(state)?
        .ok_or_else(|| "Supabase cloud sync is not set up yet.".to_string())?;
    let e2ee_key = load_e2ee_key(state)?
        .ok_or_else(|| "Set a cloud encryption passphrase before using cloud sync.".to_string())?;
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let session = ensure_fresh_session(&client, state, &credentials).await?;
    let peer_key = default_peer_key(&credentials.project_url);

    let cursor = {
        let guard = state
            .db
            .lock()
            .map_err(|_| "database lock poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Local database is locked.".to_string())?;
        db::get_sync_cursor(conn, &peer_key)?
    };
    let mut last_pulled = cursor.as_ref().and_then(|value| value.last_pulled_hlc.clone());
    let mut last_pushed = cursor.as_ref().and_then(|value| value.last_pushed_hlc.clone());

    let mut summary = CloudSyncSummary {
        peer_key: peer_key.clone(),
        pull_received: 0,
        conflicts_resolved: 0,
        pushed_changes: 0,
        media_uploaded: 0,
        media_downloaded: 0,
        media_already_present: 0,
        media_errors: Vec::new(),
    };

    // Pull remote deltas page by page and apply them through the LWW engine.
    for _ in 0..MAX_PAGES {
        let payload = api_json(
            &client,
            Method::POST,
            &format!("{}/rest/v1/rpc/pull_sync_changes", credentials.project_url),
            &credentials,
            Some(&session.access_token),
            Some(&json!({ "p_since_hlc": last_pulled, "p_limit": PULL_LIMIT })),
        )
        .await?;
        let rows = payload
            .as_array()
            .ok_or_else(|| "Supabase pull response was not an array.".to_string())?;
        if rows.is_empty() {
            break;
        }
        let mut changes = Vec::with_capacity(rows.len());
        let mut page_max: Option<String> = None;
        for row in rows {
            let hlc = row
                .get("hlc")
                .and_then(Value::as_str)
                .ok_or_else(|| "Supabase returned a malformed sync change row.".to_string())?
                .to_string();
            let table_name = row
                .get("table_name")
                .and_then(Value::as_str)
                .ok_or_else(|| "Supabase returned a malformed sync change row.".to_string())?
                .to_string();
            let row_id = row
                .get("row_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Supabase returned a malformed sync change row.".to_string())?
                .to_string();
            let column_name = row
                .get("column_name")
                .and_then(Value::as_str)
                .ok_or_else(|| "Supabase returned a malformed sync change row.".to_string())?
                .to_string();
            let origin_device_id = row
                .get("origin_device_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Supabase returned a malformed sync change row.".to_string())?
                .to_string();
            let value_json = match row.get("value_json") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                Some(_) => return Err("Supabase returned a malformed value_json.".to_string()),
            };
            let decrypted = decrypt_change_value(
                &e2ee_key,
                value_json,
                &hlc,
                &table_name,
                &row_id,
                &column_name,
            )?;
            if page_max.as_deref().map(|current| hlc.as_str() > current).unwrap_or(true) {
                page_max = Some(hlc.clone());
            }
            changes.push(db::HlcChangeRow {
                hlc,
                table_name,
                row_id,
                column_name,
                value_json: decrypted,
                origin_device_id,
                applied_locally: 0,
            });
        }
        let row_count = changes.len();
        let page_result = {
            let guard = state
                .db
                .lock()
                .map_err(|_| "database lock poisoned".to_string())?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| "Local database is locked.".to_string())?;
            let applied = db::apply_remote_changes(conn, &changes)?;
            if let Some(max_hlc) = page_max.as_ref() {
                if last_pulled.as_deref().map(|current| max_hlc.as_str() > current).unwrap_or(true) {
                    last_pulled = Some(max_hlc.clone());
                }
            }
            db::save_sync_cursor(
                conn,
                &peer_key,
                last_pulled.as_deref(),
                last_pushed.as_deref(),
                now_ms(),
                None,
            )?;
            applied
        };
        summary.pull_received += row_count;
        summary.conflicts_resolved += page_result.conflicts_resolved;
        if page_result.accepted_changes > 0 || page_result.conflicts_resolved > 0 {
            if let Some(handle) = state.app_handle.get() {
                let _ = handle.emit(
                    "pita-sync-applied",
                    json!({
                        "acceptedChanges": page_result.accepted_changes,
                        "appliedColumns": page_result.applied_columns,
                        "newRows": page_result.new_rows,
                        "conflictsResolved": page_result.conflicts_resolved,
                    }),
                );
            }
        }
        if row_count < PULL_LIMIT as usize {
            break;
        }
    }

    // Push local outbox changes, encrypting each value before upload.
    for _ in 0..MAX_PAGES {
        let batch = {
            let guard = state
                .db
                .lock()
                .map_err(|_| "database lock poisoned".to_string())?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| "Local database is locked.".to_string())?;
            db::list_outbox_changes(conn, last_pushed.as_deref(), PULL_LIMIT)?
        };
        if batch.is_empty() {
            break;
        }
        let mut rows = Vec::with_capacity(batch.len());
        let mut batch_max: Option<String> = None;
        for change in &batch {
            let encrypted = encrypt_change_value(
                &e2ee_key,
                change.value_json.as_deref(),
                &change.hlc,
                &change.table_name,
                &change.row_id,
                &change.column_name,
            )?;
            if batch_max
                .as_deref()
                .map(|current| change.hlc.as_str() > current)
                .unwrap_or(true)
            {
                batch_max = Some(change.hlc.clone());
            }
            rows.push(json!({
                "hlc": change.hlc,
                "table_name": change.table_name,
                "row_id": change.row_id,
                "column_name": change.column_name,
                "value_json": encrypted,
                "origin_device_id": change.origin_device_id,
            }));
        }
        let batch_len = rows.len();
        let url = format!(
            "{}/rest/v1/sync_changes?on_conflict=user_id,hlc,table_name,row_id,column_name",
            credentials.project_url
        );
        let response = client
            .post(url)
            .header("apikey", &credentials.publishable_key)
            .header(AUTHORIZATION, format!("Bearer {}", session.access_token))
            .header("Prefer", "resolution=ignore-duplicates,return=representation")
            .json(&rows)
            .send()
            .await
            .map_err(|error| format!("Could not reach Supabase: {error}"))?;
        if !response.status().is_success() {
            return Err(response_error(response, "Supabase push failed").await);
        }
        let inserted: Value = response
            .json()
            .await
            .map_err(|error| format!("Supabase returned invalid JSON: {error}"))?;
        let inserted_count = inserted.as_array().map(|items| items.len()).unwrap_or(0);
        summary.pushed_changes += inserted_count;
        if let Some(max_hlc) = batch_max {
            if last_pushed
                .as_deref()
                .map(|current| max_hlc.as_str() > current)
                .unwrap_or(true)
            {
                last_pushed = Some(max_hlc);
            }
        }
        let guard = state
            .db
            .lock()
            .map_err(|_| "database lock poisoned".to_string())?;
        if let Some(conn) = guard.as_ref() {
            db::save_sync_cursor(
                conn,
                &peer_key,
                last_pulled.as_deref(),
                last_pushed.as_deref(),
                now_ms(),
                None,
            )?;
        }
        drop(guard);
        if batch_len < PULL_LIMIT as usize {
            break;
        }
    }

    sync_media(state, &client, &credentials, &session, &e2ee_key, &mut summary).await?;

    {
        let guard = state
            .db
            .lock()
            .map_err(|_| "database lock poisoned".to_string())?;
        if let Some(conn) = guard.as_ref() {
            db::save_sync_cursor(
                conn,
                &peer_key,
                last_pulled.as_deref(),
                last_pushed.as_deref(),
                now_ms(),
                None,
            )?;
        }
    }
    Ok(summary)
}

/// Background relay loop: drain cloud deltas shortly after launch and every
/// five minutes after waking. Skips silently until credentials, session and
/// encryption key are all set up.
///
pub async fn auto_sync_loop(state: Arc<AppState>) {
    tokio::time::sleep(Duration::from_secs(3)).await;
    loop {
        let ready = matches!(
            (
                load_credentials(&state),
                load_session(&state),
                load_e2ee_key(&state),
            ),
            (Ok(Some(_)), Ok(Some(_)), Ok(Some(_)))
        );
        if ready {
            let _guard = CLOUD_SYNC_LOCK.lock().await;
            if let Ok(summary) = run_cloud_sync(&state).await {
                if let Some(handle) = state.app_handle.get() {
                    let _ = handle.emit("cloud-sync-completed", &summary);
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(300)).await;
    }
}

#[tauri::command]
pub async fn cloud_sync_now(
    state: State<'_, Arc<AppState>>,
) -> Result<CloudSyncSummary, String> {
    let app_state = state.inner().clone();
    let _guard = CLOUD_SYNC_LOCK.lock().await;
    let result = run_cloud_sync(&app_state).await;
    if let Err(error) = &result {
        if let Ok(guard) = app_state.db.lock() {
            if let Some(conn) = guard.as_ref() {
                if let Ok(Some(credentials)) = load_credentials(&app_state) {
                    let peer_key = default_peer_key(&credentials.project_url);
                    let _ = db::save_sync_cursor(
                        conn,
                        &peer_key,
                        None,
                        None,
                        now_ms(),
                        Some(error),
                    );
                }
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn e2ee_matches_typescript_fixed_vector() {
        let key = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        let aad = change_aad(
            "001766148000000-0001-0193c9f2a1b4",
            "transactions",
            "0193c9f2-a1b4-7c3d-8e9f-0123456789ab",
            "notes",
        );
        let nonce = [0u8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        let envelope = encrypt_string_with_nonce(key, "\"hello\"", &aad, nonce).expect("encrypt");
        assert_eq!(
            envelope,
            "pita-e2ee:v1:AAECAwQFBgcICQoLZWqzd6mK4L5pqH8858aQuFxwGqMbyak"
        );
        assert_eq!(decrypt_string(key, &envelope, &aad).expect("decrypt"), "\"hello\"");
        assert!(decrypt_string(key, &envelope, "other-aad").is_err());
    }

    #[test]
    fn key_derivation_and_media_roundtrip() {
        let key = derive_sync_key_hex("correct horse battery staple", "https://abc.supabase.co")
            .expect("derive");
        assert_eq!(key.len(), 64);
        let plain = b"receipt-bytes";
        let sha = hex::encode(Sha256::digest(plain));
        let sealed = encrypt_media(&key, plain, &sha).expect("encrypt media");
        assert_eq!(&sealed[..9], E2EE_MEDIA_MAGIC);
        assert_eq!(decrypt_media(&key, &sealed, &sha).expect("decrypt media"), plain);
        assert!(decrypt_media(&key, &sealed, &"0".repeat(64)).is_err());
    }

    #[test]
    fn publishable_key_guard_rejects_secret_and_service_role() {
        assert!(validate_publishable_key("sb_secret_1234567890").is_err());
        assert!(validate_publishable_key("eyJ.service_role.sig").is_err());
        assert!(validate_publishable_key("sb_publishable_12345678").is_ok());
        assert!(validate_project_url("http://abc.supabase.co").is_err());
        assert_eq!(
            validate_project_url("https://abc.supabase.co/").expect("url"),
            "https://abc.supabase.co"
        );
    }
}
