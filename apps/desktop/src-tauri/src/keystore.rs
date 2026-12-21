use std::path::Path;

use tauri_plugin_stronghold::stronghold::Stronghold;

use crate::derive_stronghold_key;

const VAULT_CLIENT_ID: &[u8] = b"pita-database";
const MASTER_KEY_RECORD: &[u8] = b"sqlcipher-master-key-hex";
const PAIRING_SECRET_RECORD: &[u8] = b"sync-pairing-secret";
const VAULT_FILE_NAME: &str = "pita-vault.hold";

fn is_valid_key_hex(key_hex: &str) -> bool {
    key_hex.len() == 64
        && key_hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn vault_password(device_id: &str) -> String {
    if let Ok(password) = std::env::var("PITA_VAULT_PASSWORD") {
        if password.len() >= 16 {
            return password;
        }
    }
    // Stable per-device password so the Stronghold vault can be reopened on
    // next launch without a login prompt. Override with PITA_VAULT_PASSWORD.
    let machine_id = std::fs::read_to_string("/etc/machine-id")
        .or_else(|_| std::fs::read_to_string("/var/lib/dbus/machine-id"))
        .unwrap_or_default();
    format!("pita-vault-v1:{}:{}", device_id, machine_id.trim())
}

fn generate_master_key_hex() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| format!("failed to generate master key: {error}"))?;
    Ok(hex::encode(bytes))
}

pub fn is_valid_pairing_secret(secret: &str) -> bool {
    (16..=256).contains(&secret.len())
        && secret
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !byte.is_ascii_whitespace())
}

pub fn generate_pairing_secret() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes)
        .map_err(|error| format!("failed to generate pairing secret: {error}"))?;
    Ok(hex::encode(bytes))
}

/// Read a UTF-8 record from the Stronghold vault. Empty values are treated as unset.
pub fn get_vault_record(
    data_dir: &Path,
    device_id: &str,
    record: &[u8],
) -> Result<Option<String>, String> {
    let vault_path = data_dir.join(VAULT_FILE_NAME);
    let vault_key = derive_stronghold_key(&vault_password(device_id));
    let stronghold = Stronghold::new(&vault_path, vault_key)
        .map_err(|error| format!("failed to open Stronghold vault: {error}"))?;
    let client = match stronghold.load_client(VAULT_CLIENT_ID) {
        Ok(client) => client,
        Err(_) => return Ok(None),
    };
    let store = client.store();
    let Some(bytes) = store
        .get(record)
        .map_err(|error| format!("failed to read Stronghold record: {error}"))?
    else {
        return Ok(None);
    };
    if bytes.is_empty() {
        return Ok(None);
    }
    let value = String::from_utf8(bytes)
        .map_err(|_| "stored Stronghold record is not valid UTF-8".to_string())?;
    Ok(Some(value))
}

/// Write or clear (empty string) a record in the Stronghold vault.
pub fn set_vault_record(
    data_dir: &Path,
    device_id: &str,
    record: &[u8],
    value: &str,
) -> Result<(), String> {
    let vault_path = data_dir.join(VAULT_FILE_NAME);
    let vault_key = derive_stronghold_key(&vault_password(device_id));
    let stronghold = Stronghold::new(&vault_path, vault_key)
        .map_err(|error| format!("failed to open Stronghold vault: {error}"))?;
    let client = match stronghold.load_client(VAULT_CLIENT_ID) {
        Ok(client) => client,
        Err(_) => stronghold
            .create_client(VAULT_CLIENT_ID)
            .map_err(|error| format!("failed to create Stronghold client: {error}"))?,
    };
    client
        .store()
        .insert(record.to_vec(), value.as_bytes().to_vec(), None)
        .map_err(|error| format!("failed to store Stronghold record: {error}"))?;
    stronghold
        .save()
        .map_err(|error| format!("failed to save Stronghold vault: {error}"))?;
    Ok(())
}

/// Provision or fetch the 256-bit SQLCipher master key.
///
/// The key is stored as a record in an encrypted Stronghold snapshot
/// (`pita-vault.hold`) in the app data directory. PITA_DB_KEY_HEX remains a
/// developer override.
pub fn provision_master_key(data_dir: &Path, device_id: &str) -> Result<String, String> {
    if let Ok(key_hex) = std::env::var("PITA_DB_KEY_HEX") {
        if is_valid_key_hex(&key_hex) {
            return Ok(key_hex);
        }
        return Err("PITA_DB_KEY_HEX must be 64 lowercase hex characters (32 bytes)".to_string());
    }

    let vault_path = data_dir.join(VAULT_FILE_NAME);
    let vault_key = derive_stronghold_key(&vault_password(device_id));
    let stronghold = Stronghold::new(&vault_path, vault_key)
        .map_err(|error| format!("failed to open Stronghold vault: {error}"))?;

    let client = match stronghold.load_client(VAULT_CLIENT_ID) {
        Ok(client) => client,
        Err(_) => stronghold
            .create_client(VAULT_CLIENT_ID)
            .map_err(|error| format!("failed to create Stronghold client: {error}"))?,
    };
    let store = client.store();

    if let Some(bytes) = store
        .get(MASTER_KEY_RECORD)
        .map_err(|error| format!("failed to read Stronghold record: {error}"))?
    {
        let key_hex = String::from_utf8(bytes)
            .map_err(|_| "stored Stronghold master key is not valid UTF-8".to_string())?;
        if is_valid_key_hex(&key_hex) {
            return Ok(key_hex);
        }
        return Err("stored Stronghold master key is invalid".to_string());
    }

    let key_hex = generate_master_key_hex()?;
    store
        .insert(MASTER_KEY_RECORD.to_vec(), key_hex.as_bytes().to_vec(), None)
        .map_err(|error| format!("failed to store Stronghold master key: {error}"))?;
    stronghold
        .save()
        .map_err(|error| format!("failed to save Stronghold vault: {error}"))?;
    Ok(key_hex)
}

/// Read the desktop P2P pairing secret from the Stronghold vault, if present.
pub fn get_pairing_secret(data_dir: &Path, device_id: &str) -> Result<Option<String>, String> {
    let vault_path = data_dir.join(VAULT_FILE_NAME);
    let vault_key = derive_stronghold_key(&vault_password(device_id));
    let stronghold = Stronghold::new(&vault_path, vault_key)
        .map_err(|error| format!("failed to open Stronghold vault: {error}"))?;
    let client = match stronghold.load_client(VAULT_CLIENT_ID) {
        Ok(client) => client,
        Err(_) => return Ok(None),
    };
    let store = client.store();
    let Some(bytes) = store
        .get(PAIRING_SECRET_RECORD)
        .map_err(|error| format!("failed to read Stronghold record: {error}"))?
    else {
        return Ok(None);
    };
    let secret = String::from_utf8(bytes)
        .map_err(|_| "stored pairing secret is not valid UTF-8".to_string())?;
    if !is_valid_pairing_secret(&secret) {
        return Err("stored pairing secret is invalid".to_string());
    }
    Ok(Some(secret))
}

/// Store the desktop P2P pairing secret in the encrypted Stronghold vault.
pub fn set_pairing_secret(data_dir: &Path, device_id: &str, secret: &str) -> Result<(), String> {
    if !is_valid_pairing_secret(secret) {
        return Err(
            "Pairing secret must be 16 to 256 printable characters with no spaces.".to_string(),
        );
    }
    let vault_path = data_dir.join(VAULT_FILE_NAME);
    let vault_key = derive_stronghold_key(&vault_password(device_id));
    let stronghold = Stronghold::new(&vault_path, vault_key)
        .map_err(|error| format!("failed to open Stronghold vault: {error}"))?;
    let client = match stronghold.load_client(VAULT_CLIENT_ID) {
        Ok(client) => client,
        Err(_) => stronghold
            .create_client(VAULT_CLIENT_ID)
            .map_err(|error| format!("failed to create Stronghold client: {error}"))?,
    };
    client
        .store()
        .insert(
            PAIRING_SECRET_RECORD.to_vec(),
            secret.as_bytes().to_vec(),
            None,
        )
        .map_err(|error| format!("failed to store pairing secret: {error}"))?;
    stronghold
        .save()
        .map_err(|error| format!("failed to save Stronghold vault: {error}"))?;
    Ok(())
}

/// Resolve the active pairing secret on startup. A valid PITA_SYNC_SECRET
/// environment override wins; otherwise load from Stronghold or generate one.
pub fn provision_pairing_secret(
    data_dir: &Path,
    device_id: &str,
    env_secret: Option<&str>,
) -> Result<Option<String>, String> {
    if let Some(secret) = env_secret {
        if is_valid_pairing_secret(secret) {
            return Ok(Some(secret.to_string()));
        }
        return Err(
            "PITA_SYNC_SECRET must be 16 to 256 printable characters with no spaces".to_string(),
        );
    }
    if let Some(stored) = get_pairing_secret(data_dir, device_id)? {
        return Ok(Some(stored));
    }
    let generated = generate_pairing_secret()?;
    set_pairing_secret(data_dir, device_id, &generated)?;
    Ok(Some(generated))
}
