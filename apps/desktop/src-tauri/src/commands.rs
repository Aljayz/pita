use std::net::Ipv4Addr;
use std::sync::Arc;

use base64::Engine as _;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;

use crate::keystore;
use crate::sync_server::{self, AppState, ListenerStatus};
use crate::workbench;

fn with_conn<T>(
    state: &AppState,
    action: impl FnOnce(&Connection, &str) -> Result<T, String>,
) -> Result<T, String> {
    let guard = state
        .db
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    let conn = guard.as_ref().ok_or_else(|| {
        "Local database is locked (no SQLCipher key configured).".to_string()
    })?;
    action(conn, &state.device_id)
}

/// Run a local database mutation and notify connected phones after it commits.
fn with_mutation_conn<T>(
    state: &AppState,
    action: impl FnOnce(&Connection, &str) -> Result<T, String>,
) -> Result<T, String> {
    let result = with_conn(state, action)?;
    state.notify_changes_available();
    Ok(result)
}

fn mask_secret(secret: &str) -> String {
    let characters: Vec<char> = secret.chars().collect();
    if characters.len() <= 8 {
        return "********".to_string();
    }
    let prefix: String = characters[..4].iter().collect();
    let suffix: String = characters[characters.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncEndpointPayload {
    pub label: String,
    pub url: String,
    pub kind: String,
}

fn bind_host_port(bind: &str) -> (&str, u16) {
    match bind.trim().rsplit_once(':') {
        Some((host, port)) => (
            host.trim().trim_start_matches('[').trim_end_matches(']'),
            port.parse::<u16>().unwrap_or(sync_server::DEFAULT_SYNC_PORT),
        ),
        None => (bind.trim(), sync_server::DEFAULT_SYNC_PORT),
    }
}

fn is_loopback_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "localhost" || host == "::1" || host.starts_with("127.")
}

fn is_wildcard_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host.is_empty() || host == "0.0.0.0" || host == "::"
}

fn classify_ipv4(ip: Ipv4Addr) -> (u8, &'static str, &'static str) {
    let octets = ip.octets();
    if octets[0] == 100 && (64..=127).contains(&octets[1]) {
        (0, "tailscale", "Tailscale")
    } else if ip.is_private() {
        (1, "lan", "Local network")
    } else {
        (2, "network", "Network")
    }
}

fn format_host_for_url(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    }
}

/// Reachable phone endpoints for the active listener. Loopback binds return
/// no LAN/Tailscale endpoints because phones cannot route to them.
fn available_endpoints(bind: &str) -> Vec<SyncEndpointPayload> {
    let (raw_host, port) = bind_host_port(bind);
    if raw_host.is_empty() || is_loopback_host(raw_host) {
        return Vec::new();
    }
    if !is_wildcard_host(raw_host) {
        return vec![SyncEndpointPayload {
            label: "Active listener".to_string(),
            url: format!("http://{}:{port}", format_host_for_url(raw_host)),
            kind: "custom".to_string(),
        }];
    }

    let mut candidates: Vec<(u8, Ipv4Addr, &'static str, &'static str)> = Vec::new();
    if let Ok(interfaces) = if_addrs::get_if_addrs() {
        for interface in interfaces {
            if let if_addrs::IfAddr::V4(v4) = interface.addr {
                let ip = v4.ip;
                if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() {
                    continue;
                }
                if candidates.iter().any(|(_, existing, _, _)| *existing == ip) {
                    continue;
                }
                let (rank, kind, label) = classify_ipv4(ip);
                candidates.push((rank, ip, kind, label));
            }
        }
    }
    candidates.sort_by_key(|(rank, ip, _, _)| (*rank, *ip));
    candidates
        .into_iter()
        .map(|(_, ip, kind, label)| SyncEndpointPayload {
            label: label.to_string(),
            url: format!("http://{ip}:{port}"),
            kind: kind.to_string(),
        })
        .collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusPayload {
    pub device_id: String,
    pub listener: ListenerStatus,
    pub peer_count: usize,
    pub pairing_secret_masked: Option<String>,
    pub pairing_secret_managed_by_env: bool,
    pub suggested_bind: String,
    pub endpoints: Vec<SyncEndpointPayload>,
}

// ---------------------------------------------------------------------------
// Workbench data commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn workbench_overview(
    state: State<'_, Arc<AppState>>,
) -> Result<workbench::OverviewPayload, String> {
    with_conn(state.inner(), |conn, _device| workbench::overview(conn))
}

#[tauri::command]
pub fn list_accounts(state: State<'_, Arc<AppState>>) -> Result<Vec<workbench::AccountView>, String> {
    with_conn(state.inner(), |conn, _device| workbench::list_accounts(conn))
}

#[tauri::command]
pub fn create_account(
    state: State<'_, Arc<AppState>>,
    input: workbench::CreateAccountInput,
) -> Result<String, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::create_account(conn, device, input)
    })
}

#[tauri::command]
pub fn list_categories(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<workbench::CategoryView>, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::list_categories(conn)
    })
}

#[tauri::command]
pub fn list_transactions(
    state: State<'_, Arc<AppState>>,
    filter: workbench::TransactionFilter,
) -> Result<workbench::TransactionPage, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::list_transactions(conn, filter)
    })
}

#[tauri::command]
pub fn get_transaction_detail(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::TransactionDetail, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::get_transaction_detail(conn, &id)
    })
}

#[tauri::command]
pub fn create_transaction(
    state: State<'_, Arc<AppState>>,
    input: workbench::TransactionInput,
) -> Result<String, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::create_transaction(conn, device, input)
    })
}

#[tauri::command]
pub fn update_transaction(
    state: State<'_, Arc<AppState>>,
    id: String,
    input: workbench::UpdateTransactionInput,
) -> Result<workbench::UpdateResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::update_transaction(conn, device, &id, input)
    })
}

#[tauri::command]
pub fn delete_transaction(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::UpdateResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::delete_transaction(conn, device, &id)
    })
}

#[tauri::command]
pub fn bulk_assign_category(
    state: State<'_, Arc<AppState>>,
    transaction_ids: Vec<String>,
    category_id: String,
) -> Result<workbench::BulkCategoryResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::bulk_assign_category(conn, device, transaction_ids, &category_id)
    })
}

#[tauri::command]
pub fn list_budgets(
    state: State<'_, Arc<AppState>>,
    period_start_ms: i64,
    period_end_ms: i64,
    previous_start_ms: Option<i64>,
    previous_end_ms: Option<i64>,
) -> Result<Vec<workbench::BudgetView>, String> {
    let span = period_end_ms
        .checked_sub(period_start_ms)
        .ok_or_else(|| "Budget period range is invalid.".to_string())?;
    if span <= 0 {
        return Err("Budget period end must be after start.".to_string());
    }
    let previous_start = previous_start_ms.unwrap_or(period_start_ms - span);
    let previous_end = previous_end_ms.unwrap_or(period_start_ms);
    with_conn(state.inner(), |conn, _device| {
        workbench::list_budgets(conn, period_start_ms, period_end_ms, previous_start, previous_end)
    })
}

#[tauri::command]
pub fn create_budget(
    state: State<'_, Arc<AppState>>,
    input: workbench::CreateBudgetInput,
) -> Result<String, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::create_budget(conn, device, input)
    })
}

#[tauri::command]
pub fn delete_budget(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::SoftDeleteResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::delete_budget(conn, device, &id)
    })
}

#[tauri::command]
pub fn list_recurring_bills(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<workbench::RecurringBillView>, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::list_recurring_bills(conn)
    })
}

#[tauri::command]
pub fn create_recurring_bill(
    state: State<'_, Arc<AppState>>,
    input: workbench::CreateRecurringBillInput,
) -> Result<String, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::create_recurring_bill(conn, device, input)
    })
}

#[tauri::command]
pub fn update_account(
    state: State<'_, Arc<AppState>>,
    id: String,
    input: workbench::UpdateAccountInput,
) -> Result<workbench::UpdateResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::update_account(conn, device, &id, input)
    })
}

#[tauri::command]
pub fn delete_account(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::UpdateResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::delete_account(conn, device, &id)
    })
}

#[tauri::command]
pub fn create_transfer(
    state: State<'_, Arc<AppState>>,
    input: workbench::CreateTransferInput,
) -> Result<String, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::create_transfer(conn, device, input)
    })
}

#[tauri::command]
pub fn mark_bill_paid(
    state: State<'_, Arc<AppState>>,
    bill_id: String,
    paid_at: i64,
    occurred_at: i64,
) -> Result<workbench::MarkBillPaidResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::mark_bill_paid(conn, device, &bill_id, paid_at, occurred_at)
    })
}

#[tauri::command]
pub fn set_recurring_bill_paused(
    state: State<'_, Arc<AppState>>,
    id: String,
    paused: bool,
) -> Result<workbench::UpdateResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::set_recurring_bill_paused(conn, device, &id, paused)
    })
}

#[tauri::command]
pub fn delete_recurring_bill(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::SoftDeleteResult, String> {
    with_mutation_conn(state.inner(), |conn, device| {
        workbench::delete_recurring_bill(conn, device, &id)
    })
}

#[tauri::command]
pub fn list_bill_payment_transactions(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<workbench::BillPaymentTransactionView>, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::list_bill_payment_transactions(conn)
    })
}

// ---------------------------------------------------------------------------
// Local P2P sync control panel commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn sync_status(state: State<'_, Arc<AppState>>) -> Result<SyncStatusPayload, String> {
    let app_state = state.inner();
    let listener = sync_server::listener_status(app_state)?;
    let secret = app_state
        .sync_secret
        .read()
        .map_err(|_| "sync secret lock poisoned".to_string())?
        .clone();
    let peer_count = sync_server::peer_views(app_state).len();
    let suggested_bind = if listener.bind.trim().is_empty() {
        format!("0.0.0.0:{}", sync_server::DEFAULT_SYNC_PORT)
    } else {
        listener.bind.clone()
    };
    let endpoints = available_endpoints(&listener.bind);
    Ok(SyncStatusPayload {
        device_id: app_state.device_id.clone(),
        listener,
        peer_count,
        pairing_secret_masked: secret.as_deref().map(mask_secret),
        pairing_secret_managed_by_env: std::env::var("PITA_SYNC_SECRET")
            .ok()
            .filter(|value| keystore::is_valid_pairing_secret(value))
            .is_some(),
        suggested_bind,
        endpoints,
    })
}

#[tauri::command]
pub fn start_sync_listener(
    state: State<'_, Arc<AppState>>,
    bind: String,
) -> Result<ListenerStatus, String> {
    sync_server::start_listener(state.inner(), bind)
}

#[tauri::command]
pub fn stop_sync_listener(state: State<'_, Arc<AppState>>) -> Result<ListenerStatus, String> {
    sync_server::stop_listener(state.inner())
}

#[tauri::command]
pub fn reveal_pairing_secret(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    state
        .inner()
        .sync_secret
        .read()
        .map_err(|_| "sync secret lock poisoned".to_string())?
        .clone()
        .ok_or_else(|| "No pairing secret is configured.".to_string())
}

#[tauri::command]
pub fn set_pairing_secret(
    state: State<'_, Arc<AppState>>,
    secret: String,
) -> Result<String, String> {
    let app_state = state.inner();
    let secret = secret.trim().to_string();
    keystore::set_pairing_secret(&app_state.data_dir, &app_state.device_id, &secret)?;
    {
        let mut guard = app_state
            .sync_secret
            .write()
            .map_err(|_| "sync secret lock poisoned".to_string())?;
        *guard = Some(secret.clone());
    }
    Ok(mask_secret(&secret))
}

#[tauri::command]
pub fn rotate_pairing_secret(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    let app_state = state.inner();
    let secret = keystore::generate_pairing_secret()?;
    keystore::set_pairing_secret(&app_state.data_dir, &app_state.device_id, &secret)?;
    {
        let mut guard = app_state
            .sync_secret
            .write()
            .map_err(|_| "sync secret lock poisoned".to_string())?;
        *guard = Some(secret.clone());
    }
    Ok(secret)
}

#[tauri::command]
pub fn list_sync_peers(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<sync_server::PeerActivityView>, String> {
    Ok(sync_server::peer_views(state.inner()))
}

// ---------------------------------------------------------------------------
// On-demand receipt media loading for the desktop workbench
// ---------------------------------------------------------------------------

const MAX_MEDIA_BLOB_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaBlobPayload {
    pub sha256: String,
    pub mime_type: String,
    pub byte_size: usize,
    pub base64: String,
}

fn is_valid_media_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn sniff_media_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        "image/jpeg"
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"%PDF-") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}

fn read_media_blob(state: &AppState, sha256: &str) -> Result<MediaBlobPayload, String> {
    if !is_valid_media_sha256(sha256) {
        return Err("Media id must be 64 lowercase hex characters.".to_string());
    }
    let path = state.media_dir.join(&sha256[0..2]).join(sha256);
    let bytes = std::fs::read(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "Receipt image is not stored on this desktop yet.".to_string()
        } else {
            format!("Failed to read receipt image: {error}")
        }
    })?;
    if bytes.len() > MAX_MEDIA_BLOB_BYTES {
        return Err("Receipt image exceeds the 16 MB limit.".to_string());
    }
    let digest = hex::encode(Sha256::digest(&bytes));
    if digest != sha256 {
        return Err("Receipt image failed its SHA-256 integrity check.".to_string());
    }
    let metadata_mime = state.db.lock().ok().and_then(|guard| {
        guard.as_ref().and_then(|conn| {
            conn.query_row(
                "SELECT mime_type FROM media_assets WHERE sha256 = ?1",
                [sha256],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
        })
    });
    let mime_type = metadata_mime.unwrap_or_else(|| sniff_media_mime(&bytes).to_string());
    Ok(MediaBlobPayload {
        sha256: sha256.to_string(),
        mime_type,
        byte_size: bytes.len(),
        base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
    })
}

/// Read a receipt blob from the local CAS, verify its SHA-256 and return it
/// as base64 so the workbench can render it without exposing the media folder.
#[tauri::command]
pub fn get_media_blob(
    state: State<'_, Arc<AppState>>,
    sha256: String,
) -> Result<MediaBlobPayload, String> {
    read_media_blob(state.inner(), &sha256)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_and_non_wildcard_binds() {
        assert!(available_endpoints("127.0.0.1:47821").is_empty());
        assert!(available_endpoints("localhost:47821").is_empty());
        assert_eq!(
            available_endpoints("192.168.1.20:50000"),
            vec![SyncEndpointPayload {
                label: "Active listener".to_string(),
                url: "http://192.168.1.20:50000".to_string(),
                kind: "custom".to_string(),
            }]
        );
    }

    #[test]
    fn classifies_tailscale_lan_and_public_ipv4() {
        assert_eq!(classify_ipv4(Ipv4Addr::new(100, 64, 0, 10)).0, 0);
        assert_eq!(classify_ipv4(Ipv4Addr::new(100, 64, 0, 10)).1, "tailscale");
        assert_eq!(classify_ipv4(Ipv4Addr::new(192, 168, 1, 20)).0, 1);
        assert_eq!(classify_ipv4(Ipv4Addr::new(10, 0, 0, 5)).1, "lan");
        assert_eq!(classify_ipv4(Ipv4Addr::new(8, 8, 8, 8)).1, "network");
    }

    fn media_test_state(media_dir: std::path::PathBuf) -> AppState {
        AppState {
            device_id: "desktop-test".to_string(),
            app_version: "0.1.0".to_string(),
            schema_version: crate::db::SCHEMA_VERSION,
            db: std::sync::Mutex::new(None),
            sync_secret: std::sync::RwLock::new(None),
            media_dir,
            data_dir: std::env::temp_dir(),
            listener: std::sync::Mutex::new(sync_server::ListenerControl {
                bind: String::new(),
                bound_addr: None,
                running: false,
                status: "stopped".to_string(),
                error: None,
                shutdown: None,
                generation: 0,
            }),
            peers: std::sync::Mutex::new(std::collections::BTreeMap::new()),
            app_handle: std::sync::OnceLock::new(),
            changes_tx: tokio::sync::broadcast::channel(64).0,
            shutdown_tx: tokio::sync::broadcast::channel(8).0,
        }
    }

    #[test]
    fn media_blob_verifies_digest_and_detects_mime() {
        let unique = format!(
            "pita-command-media-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let media_dir = std::env::temp_dir().join(unique);
        let bytes: Vec<u8> = vec![0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];
        let sha256 = hex::encode(Sha256::digest(&bytes));
        let path = media_dir.join(&sha256[0..2]).join(&sha256);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let state = media_test_state(media_dir.clone());

        let blob = read_media_blob(&state, &sha256).expect("media blob");
        assert_eq!(blob.sha256, sha256);
        assert_eq!(blob.mime_type, "image/jpeg");
        assert_eq!(blob.byte_size, bytes.len());
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(&blob.base64).unwrap(),
            bytes
        );

        let missing_sha = "0".repeat(64);
        assert!(read_media_blob(&state, &missing_sha).is_err());
        assert!(read_media_blob(&state, "not-a-sha").is_err());

        std::fs::write(&path, [0u8, 1u8, 2u8, 3u8]).unwrap();
        assert!(read_media_blob(&state, &sha256)
            .unwrap_err()
            .contains("SHA-256"));
        let _ = std::fs::remove_dir_all(media_dir);
    }
}
