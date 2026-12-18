use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u32 = 1;
pub const MIGRATION_V1_SQL: &str =
    include_str!("../../../../packages/shared-schema/migrations/0000_initial.sql");
pub const SQLCIPHER_UNAVAILABLE_MESSAGE: &str =
    "SQLCipher unavailable: refusing to store unencrypted financial data.";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HlcChangeRow {
    pub hlc: String,
    pub table_name: String,
    pub row_id: String,
    pub column_name: String,
    pub value_json: Option<String>,
    pub origin_device_id: String,
    pub applied_locally: i64,
}

/// Read `PRAGMA cipher_version` and fail hard on null/empty (plain SQLite).
pub fn assert_cipher_available(conn: &Connection) -> Result<String, String> {
    let version: Option<String> = conn
        .query_row("PRAGMA cipher_version", [], |row| row.get(0))
        .optional()
        .map_err(|error| error.to_string())?;
    match version
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => Ok(value),
        None => Err(SQLCIPHER_UNAVAILABLE_MESSAGE.to_string()),
    }
}

/// Open the local database with a mandatory SQLCipher check before keying.
///
/// Order matters: `assert_cipher_available` runs BEFORE `PRAGMA key` so a plain
/// SQLite build can never silently accept the key and store plaintext data.
pub fn open_encrypted(path: &Path, key_hex: &str) -> Result<Connection, String> {
    if key_hex.len() != 64 || !key_hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("SQLCipher raw key must be 64 hex characters (32 bytes)".to_string());
    }
    let conn = Connection::open(path).map_err(|error| error.to_string())?;
    assert_cipher_available(&conn)?;
    conn.execute_batch(&format!("PRAGMA key = \"x'{key_hex}'\";"))
        .map_err(|error| error.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    )
    .map_err(|error| error.to_string())?;
    // A wrong key fails on the first real read; surface that immediately.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |row| {
        row.get::<_, i64>(0)
    })
    .map_err(|error| format!("SQLCipher key check failed: {error}"))?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<(), String> {
    let current: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if current > SCHEMA_VERSION as i64 {
        return Err(format!(
            "Database schema version {current} is newer than this app supports ({SCHEMA_VERSION})"
        ));
    }
    if current < 1 {
        let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
        tx.execute_batch(MIGRATION_V1_SQL)
            .map_err(|error| error.to_string())?;
        tx.pragma_update(None, "user_version", 1)
            .map_err(|error| error.to_string())?;
        tx.commit().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn max_hlc(conn: &Connection) -> Result<Option<String>, String> {
    conn.query_row("SELECT MAX(hlc) FROM hlc_changes", [], |row| row.get(0))
        .map_err(|error| error.to_string())
}

pub fn pull_changes(
    conn: &Connection,
    since_hlc: Option<&str>,
    limit: u32,
) -> Result<(Vec<HlcChangeRow>, bool), String> {
    let fetch_limit = i64::from(limit) + 1;
    let mut statement = conn
        .prepare(
            "SELECT hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally
             FROM hlc_changes
             WHERE (?1 IS NULL OR hlc > ?1)
             ORDER BY hlc ASC
             LIMIT ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![since_hlc, fetch_limit], |row| {
            Ok(HlcChangeRow {
                hlc: row.get(0)?,
                table_name: row.get(1)?,
                row_id: row.get(2)?,
                column_name: row.get(3)?,
                value_json: row.get(4)?,
                origin_device_id: row.get(5)?,
                applied_locally: row.get(6)?,
            })
        })
        .map_err(|error| error.to_string())?;

    let mut changes = Vec::new();
    for row in rows {
        changes.push(row.map_err(|error| error.to_string())?);
    }
    let has_more = changes.len() > limit as usize;
    if has_more {
        changes.truncate(limit as usize);
    }
    Ok((changes, has_more))
}

/// Idempotently append received changes to the local HLC log. Returns the
/// number of rows actually inserted.
pub fn insert_changes(conn: &Connection, changes: &[HlcChangeRow]) -> Result<usize, String> {
    let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
    let mut accepted = 0usize;
    {
        let mut statement = tx
            .prepare(
                "INSERT OR IGNORE INTO hlc_changes
                   (hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|error| error.to_string())?;
        for change in changes {
            let inserted = statement
                .execute(params![
                    change.hlc,
                    change.table_name,
                    change.row_id,
                    change.column_name,
                    change.value_json,
                    change.origin_device_id,
                    change.applied_locally
                ])
                .map_err(|error| error.to_string())?;
            accepted += inserted;
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(accepted)
}
