mod commands;
mod db;
mod keystore;
mod sync_server;
mod workbench;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, RwLock};

use tauri::Manager;
use tauri_plugin_stronghold::Builder as StrongholdBuilder;

const VAULT_SALT: &[u8] = b"pita-stronghold-vault-v1";

/// Argon2id password -> 32-byte Stronghold vault key.
pub(crate) fn derive_stronghold_key(password: &str) -> Vec<u8> {
    use argon2::{Algorithm, Argon2, Params, Version};

    let params = match Params::new(65536, 3, 1, Some(32)) {
        Ok(params) => params,
        Err(_) => return Vec::new(),
    };
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = vec![0u8; 32];
    if argon2
        .hash_password_into(password.as_bytes(), VAULT_SALT, &mut out)
        .is_err()
    {
        return Vec::new();
    }
    out
}

fn default_device_id() -> String {
    let raw = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "desktop".to_string());
    let mut id: String = raw
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect();
    id = id.trim_matches('-').chars().take(64).collect();
    if id.is_empty() || !id.as_bytes()[0].is_ascii_lowercase() && !id.as_bytes()[0].is_ascii_digit()
    {
        format!("desktop-{}", if id.is_empty() { "pita" } else { id.as_str() })
    } else {
        id
    }
}

#[tauri::command]
fn app_info(state: tauri::State<'_, Arc<sync_server::AppState>>) -> serde_json::Value {
    serde_json::json!({
        "device_id": state.device_id,
        "app_version": state.app_version,
        "schema_version": state.schema_version,
    })
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(StrongholdBuilder::new(derive_stronghold_key).build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("pita.db");
            let media_dir = data_dir.join("media").join("sha256");
            std::fs::create_dir_all(&media_dir)?;

            let device_id = default_device_id();
            // Provision or fetch the 256-bit SQLCipher key from the Stronghold
            // vault, then open the database with the mandatory PRAGMA
            // cipher_version guard.
            let master_key_hex = keystore::provision_master_key(&data_dir, &device_id)?;
            let db = db::open_encrypted(&db_path, &master_key_hex)
                .map_err(std::io::Error::other)?;

            let env_secret = std::env::var("PITA_SYNC_SECRET")
                .ok()
                .filter(|secret| keystore::is_valid_pairing_secret(secret));
            let pairing_secret = keystore::provision_pairing_secret(
                &data_dir,
                &device_id,
                env_secret.as_deref(),
            )?;
            let bind = std::env::var("PITA_TAILSCALE_BIND").unwrap_or_else(|_| {
                format!("0.0.0.0:{}", sync_server::DEFAULT_SYNC_PORT)
            });

            let state = Arc::new(sync_server::AppState {
                device_id,
                app_version: app.package_info().version.to_string(),
                schema_version: db::SCHEMA_VERSION,
                db: Mutex::new(Some(db)),
                sync_secret: RwLock::new(pairing_secret),
                media_dir,
                data_dir,
                listener: Mutex::new(sync_server::ListenerControl {
                    bind: bind.clone(),
                    bound_addr: None,
                    running: false,
                    status: "stopped".to_string(),
                    error: None,
                    shutdown: None,
                    generation: 0,
                }),
                peers: Mutex::new(BTreeMap::new()),
                app_handle: std::sync::OnceLock::new(),
                changes_tx: tokio::sync::broadcast::channel(64).0,
                shutdown_tx: tokio::sync::broadcast::channel(8).0,
            });
            let _ = state.app_handle.set(app.handle().clone());
            app.manage(state.clone());

            if let Err(error) = sync_server::start_listener(&state, bind) {
                eprintln!("Pita sync listener did not start: {error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            commands::workbench_overview,
            commands::list_accounts,
            commands::create_account,
            commands::update_account,
            commands::delete_account,
            commands::create_transfer,
            commands::list_categories,
            commands::list_transactions,
            commands::get_transaction_detail,
            commands::create_transaction,
            commands::update_transaction,
            commands::delete_transaction,
            commands::bulk_assign_category,
            commands::list_budgets,
            commands::create_budget,
            commands::delete_budget,
            commands::list_recurring_bills,
            commands::create_recurring_bill,
            commands::mark_bill_paid,
            commands::set_recurring_bill_paused,
            commands::delete_recurring_bill,
            commands::list_bill_payment_transactions,
            commands::sync_status,
            commands::start_sync_listener,
            commands::stop_sync_listener,
            commands::reveal_pairing_secret,
            commands::set_pairing_secret,
            commands::rotate_pairing_secret,
            commands::list_sync_peers,
            commands::get_media_blob
        ])
        .run(tauri::generate_context!())
        .expect("error while running Project Pita desktop");
}
