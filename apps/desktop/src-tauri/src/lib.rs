mod db;
mod sync_server;

use std::sync::{Arc, Mutex};

use tauri::Manager;
use tauri_plugin_stronghold::Builder as StrongholdBuilder;

const VAULT_SALT: &[u8] = b"pita-stronghold-vault-v1";

/// Argon2id password -> 32-byte Stronghold vault key.
fn derive_stronghold_key(password: &str) -> Vec<u8> {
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

            // Phase 1: SQLCipher key provisioning is wired in Phase 2. When a
            // 32-byte hex key is supplied via the environment, open the DB with
            // the mandatory PRAGMA cipher_version guard; otherwise stay locked.
            let db = match std::env::var("PITA_DB_KEY_HEX").ok() {
                Some(key_hex) => Some(
                    db::open_encrypted(&db_path, &key_hex)
                        .map_err(|error| std::io::Error::other(error))?,
                ),
                None => None,
            };

            let sync_secret = std::env::var("PITA_SYNC_SECRET")
                .ok()
                .filter(|secret| secret.len() >= 16);
            let bind = std::env::var("PITA_TAILSCALE_BIND").unwrap_or_else(|_| {
                format!("127.0.0.1:{}", sync_server::DEFAULT_SYNC_PORT)
            });

            let state = Arc::new(sync_server::AppState {
                device_id: default_device_id(),
                app_version: app.package_info().version.to_string(),
                schema_version: db::SCHEMA_VERSION,
                db: Mutex::new(db),
                sync_secret,
                media_dir,
            });
            app.manage(state.clone());

            tauri::async_runtime::spawn(async move {
                if let Err(error) = sync_server::serve(bind, state).await {
                    eprintln!("Pita sync server stopped: {error}");
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![app_info])
        .run(tauri::generate_context!())
        .expect("error while running Project Pita desktop");
}
