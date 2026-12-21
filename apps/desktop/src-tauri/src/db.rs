use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u32 = 3;
pub const MIGRATION_V1_SQL: &str =
    include_str!("../../../../packages/shared-schema/migrations/0000_initial.sql");
pub const MIGRATION_V2_SQL: &str =
    include_str!("../../../../packages/shared-schema/migrations/0001_transaction_tags.sql");
pub const MIGRATION_V3_SQL: &str =
    include_str!("../../../../packages/shared-schema/migrations/0002_budget_periods.sql");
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

#[derive(Debug, Clone)]
pub struct ApplySummary {
    pub accepted_changes: usize,
    pub applied_columns: usize,
    pub new_rows: usize,
    pub conflicts_resolved: usize,
}

const SYNC_TABLE_COLUMNS: [(&str, &str, &[&str]); 12] = [
    (
        "devices",
        "id",
        &[
            "name",
            "platform",
            "tailscale_dns",
            "tailscale_ip",
            "last_seen_at",
            "deleted_at",
        ],
    ),
    (
        "media_assets",
        "sha256",
        &[
            "mime_type",
            "byte_size",
            "width",
            "height",
            "ext",
            "kind",
            "source_url",
            "created_at",
            "deleted_at",
        ],
    ),
    (
        "institutions",
        "id",
        &[
            "name",
            "short_name",
            "kind",
            "brand_color",
            "logo_mode",
            "logo_url",
            "logo_media_sha256",
            "is_archived",
            "deleted_at",
        ],
    ),
    (
        "accounts",
        "id",
        &[
            "institution_id",
            "name",
            "account_number_last4",
            "account_type",
            "currency_code",
            "opening_balance_minor",
            "opening_balance_date",
            "credit_limit_minor",
            "include_in_net_worth",
            "sort_order",
            "notes",
            "deleted_at",
        ],
    ),
    (
        "categories",
        "id",
        &[
            "parent_id",
            "name",
            "direction",
            "icon_name",
            "color_hex",
            "sort_order",
            "deleted_at",
        ],
    ),
    (
        "recurring_bills",
        "id",
        &[
            "name",
            "account_id",
            "category_id",
            "merchant",
            "amount_minor",
            "currency_code",
            "cadence_unit",
            "cadence_interval",
            "anchor_date_ymd",
            "next_due_ymd",
            "remind_days_before",
            "remind_time_hhmm",
            "is_auto_pay",
            "is_paused",
            "notes",
            "deleted_at",
        ],
    ),
    (
        "transactions",
        "id",
        &[
            "account_id",
            "transfer_peer_account_id",
            "transfer_group_id",
            "category_id",
            "kind",
            "amount_minor",
            "currency_code",
            "occurred_at",
            "merchant",
            "title",
            "notes",
            "tags",
            "status",
            "recurring_bill_id",
            "deleted_at",
        ],
    ),
    (
        "transaction_items",
        "id",
        &[
            "transaction_id",
            "category_id",
            "name",
            "quantity_milli",
            "unit_label",
            "unit_price_minor",
            "line_total_minor",
            "sku_or_note",
            "sort_order",
            "deleted_at",
        ],
    ),
    (
        "transaction_receipts",
        "id",
        &[
            "transaction_id",
            "media_sha256",
            "page_index",
            "caption",
            "ocr_text",
            "deleted_at",
        ],
    ),
    (
        "budgets",
        "id",
        &[
            "name",
            "period_type",
            "start_day",
            "currency_code",
            "rollover_enabled",
            "total_limit_minor",
            "deleted_at",
        ],
    ),
    (
        "budget_allocations",
        "id",
        &[
            "budget_id",
            "category_id",
            "limit_minor",
            "alert_threshold_pct",
            "deleted_at",
        ],
    ),
    (
        "bill_occurrences",
        "id",
        &[
            "recurring_bill_id",
            "due_ymd",
            "expected_amount_minor",
            "state",
            "paid_transaction_id",
            "paid_at",
            "deleted_at",
        ],
    ),
];

pub(crate) fn sync_table_entry(table_name: &str) -> Option<(&'static str, &'static [&'static str])> {
    SYNC_TABLE_COLUMNS
        .iter()
        .find(|(table, _, _)| *table == table_name)
        .map(|(_, pk, columns)| (*pk, *columns))
}

fn is_syncable_field(table_name: &str, column_name: &str) -> bool {
    sync_table_entry(table_name)
        .map(|(_, columns)| columns.contains(&column_name))
        .unwrap_or(false)
}

pub(crate) fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub(crate) fn decode_value_json(raw: &Option<String>) -> Result<SqlValue, String> {
    let Some(text) = raw else {
        return Ok(SqlValue::Null);
    };
    let parsed: serde_json::Value =
        serde_json::from_str(text).map_err(|error| format!("invalid value_json: {error}"))?;
    match parsed {
        serde_json::Value::Null => Ok(SqlValue::Null),
        serde_json::Value::String(value) => Ok(SqlValue::Text(value)),
        serde_json::Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Ok(SqlValue::Integer(integer))
            } else if let Some(float) = number.as_f64() {
                if float.is_finite() {
                    Ok(SqlValue::Real(float))
                } else {
                    Err("value_json number must be finite".to_string())
                }
            } else {
                Err("value_json number is out of range".to_string())
            }
        }
        serde_json::Value::Bool(value) => Ok(SqlValue::Integer(if value { 1 } else { 0 })),
        _ => Err("value_json must encode a string, number, boolean or null".to_string()),
    }
}

fn validate_change(change: &HlcChangeRow) -> Result<(), String> {
    if !is_syncable_field(&change.table_name, &change.column_name) {
        return Err(format!(
            "unknown or non-syncable field {}.{}",
            change.table_name, change.column_name
        ));
    }
    if change.hlc.is_empty() || change.hlc.len() > 64 {
        return Err("hlc must be a non-empty string (max 64 characters)".to_string());
    }
    if change.row_id.is_empty() || change.row_id.len() > 128 {
        return Err("row_id must be a non-empty string (max 128 characters)".to_string());
    }
    if change.origin_device_id.is_empty() || change.origin_device_id.len() > 128 {
        return Err("origin_device_id must be a non-empty string (max 128 characters)".to_string());
    }
    decode_value_json(&change.value_json)?;
    Ok(())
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
    let cipher_version = assert_cipher_available(&conn)?;
    println!("Pita desktop SQLCipher active: PRAGMA cipher_version = {cipher_version}");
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
    let mut version = current;
    if version < 1 {
        let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
        tx.execute_batch(MIGRATION_V1_SQL)
            .map_err(|error| error.to_string())?;
        tx.pragma_update(None, "user_version", 1)
            .map_err(|error| error.to_string())?;
        tx.commit().map_err(|error| error.to_string())?;
        version = 1;
    }
    if version < 2 {
        let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
        tx.execute_batch(MIGRATION_V2_SQL)
            .map_err(|error| error.to_string())?;
        tx.pragma_update(None, "user_version", 2)
            .map_err(|error| error.to_string())?;
        tx.commit().map_err(|error| error.to_string())?;
        version = 2;
    }
    if version < 3 {
        // Rebuilding budgets while budget_allocations references it requires
        // foreign-key enforcement to be off until the replacement is renamed.
        conn.execute_batch("PRAGMA foreign_keys = OFF;")
            .map_err(|error| error.to_string())?;
        let result = (|| -> Result<(), String> {
            let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
            tx.execute_batch(MIGRATION_V3_SQL)
                .map_err(|error| error.to_string())?;
            tx.pragma_update(None, "user_version", 3)
                .map_err(|error| error.to_string())?;
            tx.commit().map_err(|error| error.to_string())?;
            Ok(())
        })();
        let reenabled = conn
            .execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|error| error.to_string());
        result?;
        reenabled?;
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;
        if violations > 0 {
            return Err(format!(
                "Migration 3 left {violations} foreign-key violations."
            ));
        }
    }
    Ok(())
}

pub fn max_hlc(conn: &Connection) -> Result<Option<String>, String> {
    conn.query_row("SELECT MAX(hlc) FROM hlc_changes", [], |row| row.get(0))
        .map_err(|error| error.to_string())
}

/// Pull local changes strictly after `since_hlc`.
///
/// Page boundaries are aligned with complete HLC groups: if the limit falls in
/// the middle of an HLC batch, all rows sharing that boundary HLC are returned.
/// This keeps the `hlc > since` cursor from skipping siblings at the boundary.
pub fn pull_changes(
    conn: &Connection,
    since_hlc: Option<&str>,
    limit: u32,
) -> Result<(Vec<HlcChangeRow>, bool), String> {
    let offset = i64::from(limit.max(1)) - 1;
    let mut statement = conn
        .prepare(
            "SELECT hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally
             FROM hlc_changes
             WHERE (?1 IS NULL OR hlc > ?1)
               AND (
                 NOT EXISTS (
                   SELECT 1 FROM hlc_changes
                   WHERE (?1 IS NULL OR hlc > ?1)
                   ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC
                   LIMIT 1 OFFSET ?2
                 )
                 OR hlc <= (
                   SELECT hlc FROM hlc_changes
                   WHERE (?1 IS NULL OR hlc > ?1)
                   ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC
                   LIMIT 1 OFFSET ?2
                 )
               )
             ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![since_hlc, offset], |row| {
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
    let has_more = match changes.last() {
        Some(last) => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM hlc_changes WHERE hlc > ?1)",
                params![last.hlc],
                |row| row.get::<_, i64>(0),
            )
            .map(|exists| exists != 0)
            .map_err(|error| error.to_string())?,
        None => false,
    };
    Ok((changes, has_more))
}

fn insert_change_if_absent(
    tx: &rusqlite::Transaction<'_>,
    change: &HlcChangeRow,
) -> Result<bool, String> {
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO hlc_changes
               (hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
            params![
                change.hlc,
                change.table_name,
                change.row_id,
                change.column_name,
                change.value_json,
                change.origin_device_id,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(inserted > 0)
}

fn get_max_field_hlc(
    tx: &rusqlite::Transaction<'_>,
    table_name: &str,
    row_id: &str,
    column_name: &str,
) -> Result<Option<String>, String> {
    tx.query_row(
        "SELECT MAX(hlc) FROM hlc_changes
         WHERE table_name = ?1 AND row_id = ?2 AND column_name = ?3",
        params![table_name, row_id, column_name],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn get_row_updated_hlc(
    tx: &rusqlite::Transaction<'_>,
    table_name: &str,
    pk: &str,
    row_id: &str,
) -> Result<Option<String>, String> {
    tx.query_row(
        &format!(
            "SELECT updated_hlc FROM {} WHERE {} = ?1",
            quote_ident(table_name),
            quote_ident(pk)
        ),
        params![row_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

/// Apply incoming field-level deltas using Last-Write-Wins semantics.
///
/// Validation runs for the whole batch before the transaction starts. Applied
/// history uses INSERT OR IGNORE, only strictly newer field HLCs overwrite the
/// domain row, and missing rows buffer their columns until every required
/// column is known (so a batch or page can split a new row's columns safely).
pub fn apply_remote_changes(
    conn: &Connection,
    changes: &[HlcChangeRow],
) -> Result<ApplySummary, String> {
    for change in changes {
        validate_change(change)?;
    }

    let mut sorted = changes.to_vec();
    sorted.sort_by(|a, b| {
        (
            a.hlc.as_str(),
            a.origin_device_id.as_str(),
            a.table_name.as_str(),
            a.row_id.as_str(),
            a.column_name.as_str(),
            a.value_json.as_deref().unwrap_or(""),
        )
            .cmp(&(
                b.hlc.as_str(),
                b.origin_device_id.as_str(),
                b.table_name.as_str(),
                b.row_id.as_str(),
                b.column_name.as_str(),
                b.value_json.as_deref().unwrap_or(""),
            ))
    });

    let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(|error| error.to_string())?;

    struct BufferedRow {
        columns: BTreeMap<String, Option<String>>,
        max_hlc: String,
    }
    let mut buffered: BTreeMap<(String, String), BufferedRow> = BTreeMap::new();
    let mut summary = ApplySummary {
        accepted_changes: 0,
        applied_columns: 0,
        new_rows: 0,
        conflicts_resolved: 0,
    };

    for change in &sorted {
        let existing_max =
            get_max_field_hlc(&tx, &change.table_name, &change.row_id, &change.column_name)?;
        let inserted = insert_change_if_absent(&tx, change)?;
        if inserted {
            summary.accepted_changes += 1;
        }

        let strictly_newer = match &existing_max {
            None => true,
            Some(current) => change.hlc.as_str() > current.as_str(),
        };
        if !strictly_newer {
            // A distinct older delta lost LWW to the version already stored.
            if inserted && existing_max.is_some() {
                summary.conflicts_resolved += 1;
            }
            continue;
        }

        let (pk, _columns) = sync_table_entry(&change.table_name)
            .ok_or_else(|| format!("unknown table {}", change.table_name))?;
        let row_updated = get_row_updated_hlc(&tx, &change.table_name, pk, &change.row_id)?;
        match row_updated {
            Some(current_row_hlc) => {
                let value = decode_value_json(&change.value_json)?;
                tx.execute(
                    &format!(
                        "UPDATE {} SET {} = ?1 WHERE {} = ?2",
                        quote_ident(&change.table_name),
                        quote_ident(&change.column_name),
                        quote_ident(pk)
                    ),
                    params![value, change.row_id],
                )
                .map_err(|error| error.to_string())?;
                if change.hlc.as_str() > current_row_hlc.as_str() {
                    tx.execute(
                        &format!(
                            "UPDATE {} SET updated_hlc = ?1 WHERE {} = ?2",
                            quote_ident(&change.table_name),
                            quote_ident(pk)
                        ),
                        params![change.hlc, change.row_id],
                    )
                    .map_err(|error| error.to_string())?;
                }
                summary.applied_columns += 1;
            }
            None => {
                let key = (change.table_name.clone(), change.row_id.clone());
                let entry = buffered.entry(key).or_insert_with(|| BufferedRow {
                    columns: BTreeMap::new(),
                    max_hlc: change.hlc.clone(),
                });
                entry
                    .columns
                    .insert(change.column_name.clone(), change.value_json.clone());
                if change.hlc.as_str() > entry.max_hlc.as_str() {
                    entry.max_hlc = change.hlc.clone();
                }
                summary.applied_columns += 1;
            }
        }
    }

    for ((table_name, row_id), row) in &buffered {
        let Some((pk, sync_columns)) = sync_table_entry(table_name) else {
            continue;
        };

        // Merge buffered values with any columns that arrived in an earlier batch.
        let mut stored: BTreeMap<String, Option<String>> = BTreeMap::new();
        for column in sync_columns {
            if let Some(value) = row.columns.get(*column) {
                stored.insert((*column).to_string(), value.clone());
                continue;
            }
            let latest: Option<Option<String>> = tx
                .query_row(
                    "SELECT value_json FROM hlc_changes
                     WHERE table_name = ?1 AND row_id = ?2 AND column_name = ?3
                     ORDER BY hlc DESC LIMIT 1",
                    params![table_name, row_id, column],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if let Some(value) = latest {
                stored.insert((*column).to_string(), value);
            }
        }

        let mut required: BTreeSet<String> = BTreeSet::new();
        {
            let mut info_statement = tx
                .prepare(&format!("PRAGMA table_info({})", quote_ident(table_name)))
                .map_err(|error| error.to_string())?;
            let info_rows = info_statement
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                })
                .map_err(|error| error.to_string())?;
            for info in info_rows {
                let (name, notnull, default_value) = info.map_err(|error| error.to_string())?;
                if name != *pk
                    && name != "updated_hlc"
                    && notnull != 0
                    && default_value.is_none()
                    && sync_columns.contains(&name.as_str())
                {
                    required.insert(name);
                }
            }
        }
        if required.iter().any(|column| !stored.contains_key(column)) {
            // Row is still incomplete; history is committed and a later
            // batch/page that fills the required columns will insert it.
            continue;
        }

        let history_max: Option<String> = tx
            .query_row(
                "SELECT MAX(hlc) FROM hlc_changes WHERE table_name = ?1 AND row_id = ?2",
                params![table_name, row_id],
                |r| r.get(0),
            )
            .map_err(|error| error.to_string())?;
        let updated_hlc = match history_max {
            Some(max) if max.as_str() > row.max_hlc.as_str() => max,
            _ => row.max_hlc.clone(),
        };

        let entries: Vec<(&String, &Option<String>)> = stored.iter().collect();
        let mut insert_columns = vec![quote_ident(pk)];
        for (column, _) in &entries {
            insert_columns.push(quote_ident(column));
        }
        insert_columns.push(quote_ident("updated_hlc"));
        let placeholders: Vec<String> = (1..=entries.len() + 2).map(|i| format!("?{i}")).collect();
        let mut sql_values: Vec<SqlValue> = vec![SqlValue::Text(row_id.clone())];
        for (_, value) in &entries {
            sql_values.push(decode_value_json(value)?);
        }
        sql_values.push(SqlValue::Text(updated_hlc));
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            quote_ident(table_name),
            insert_columns.join(", "),
            placeholders.join(", ")
        );
        let mut statement = tx.prepare(&sql).map_err(|error| error.to_string())?;
        let params_iter: Vec<&dyn rusqlite::ToSql> =
            sql_values.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        statement
            .execute(params_iter.as_slice())
            .map_err(|error| error.to_string())?;
        summary.new_rows += 1;
    }

    tx.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[derive(Debug, Clone)]
pub struct SyncCursorRow {
    pub last_pulled_hlc: Option<String>,
    pub last_pushed_hlc: Option<String>,
}

pub fn get_sync_cursor(
    conn: &Connection,
    peer_key: &str,
) -> Result<Option<SyncCursorRow>, String> {
    conn.query_row(
        "SELECT last_pulled_hlc, last_pushed_hlc
         FROM sync_cursors WHERE peer_key = ?1",
        params![peer_key],
        |row| {
            let pulled: String = row.get(0)?;
            let pushed: String = row.get(1)?;
            Ok(SyncCursorRow {
                last_pulled_hlc: if pulled.is_empty() { None } else { Some(pulled) },
                last_pushed_hlc: if pushed.is_empty() { None } else { Some(pushed) },
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn save_sync_cursor(
    conn: &Connection,
    peer_key: &str,
    last_pulled_hlc: Option<&str>,
    last_pushed_hlc: Option<&str>,
    last_success_at: i64,
    last_error: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO sync_cursors
           (peer_key, last_pulled_hlc, last_pushed_hlc, last_success_at, last_error)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(peer_key) DO UPDATE SET
           last_pulled_hlc = CASE WHEN excluded.last_pulled_hlc != ''
             THEN excluded.last_pulled_hlc ELSE sync_cursors.last_pulled_hlc END,
           last_pushed_hlc = CASE WHEN excluded.last_pushed_hlc != ''
             THEN excluded.last_pushed_hlc ELSE sync_cursors.last_pushed_hlc END,
           last_success_at = excluded.last_success_at,
           last_error = excluded.last_error",
        params![
            peer_key,
            last_pulled_hlc.unwrap_or(""),
            last_pushed_hlc.unwrap_or(""),
            last_success_at,
            last_error,
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// Local outbox changes for cloud push, with HLC page-boundary alignment.
pub fn list_outbox_changes(
    conn: &Connection,
    since_hlc: Option<&str>,
    limit: u32,
) -> Result<Vec<HlcChangeRow>, String> {
    let since = since_hlc.filter(|value| !value.is_empty());
    let offset = i64::from(limit.max(1)) - 1;
    let mut statement = conn
        .prepare(
            "SELECT hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally
             FROM hlc_changes
             WHERE applied_locally = 1
               AND (?1 IS NULL OR hlc > ?1)
               AND (
                 NOT EXISTS (
                   SELECT 1 FROM hlc_changes
                   WHERE applied_locally = 1 AND (?1 IS NULL OR hlc > ?1)
                   ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC
                   LIMIT 1 OFFSET ?2
                 )
                 OR hlc <= (
                   SELECT hlc FROM hlc_changes
                   WHERE applied_locally = 1 AND (?1 IS NULL OR hlc > ?1)
                   ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC
                   LIMIT 1 OFFSET ?2
                 )
               )
             ORDER BY hlc ASC, table_name ASC, row_id ASC, column_name ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![since, offset], |row| {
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
    Ok(changes)
}

pub struct ReceiptMediaRow {
    pub sha256: String,
    pub mime_type: String,
}

/// Media blobs referenced by active receipt rows (same set the mobile app uploads).
pub fn list_receipt_media_rows(conn: &Connection) -> Result<Vec<ReceiptMediaRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT DISTINCT tr.media_sha256 AS sha256, ma.mime_type AS mime_type
             FROM transaction_receipts tr
             JOIN transactions t ON t.id = tr.transaction_id
             JOIN media_assets ma ON ma.sha256 = tr.media_sha256
             WHERE tr.deleted_at IS NULL
               AND t.deleted_at IS NULL
               AND ma.deleted_at IS NULL
             ORDER BY tr.media_sha256 ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(ReceiptMediaRow {
                sha256: row.get(0)?,
                mime_type: row.get(1)?,
            })
        })
        .map_err(|error| error.to_string())?;
    let mut media = Vec::new();
    for row in rows {
        media.push(row.map_err(|error| error.to_string())?);
    }
    Ok(media)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("open memory db");
        conn.execute_batch("PRAGMA foreign_keys = ON;").expect("pragmas");
        conn.execute_batch(MIGRATION_V1_SQL).expect("schema");
        conn.execute_batch(MIGRATION_V2_SQL).expect("schema v2");
        conn.execute_batch(MIGRATION_V3_SQL).expect("schema v3");
        conn
    }

    fn change(
        hlc: &str,
        table: &str,
        row_id: &str,
        column: &str,
        value: Option<String>,
        origin: &str,
    ) -> HlcChangeRow {
        HlcChangeRow {
            hlc: hlc.to_string(),
            table_name: table.to_string(),
            row_id: row_id.to_string(),
            column_name: column.to_string(),
            value_json: value,
            origin_device_id: origin.to_string(),
            applied_locally: 0,
        }
    }

    fn str_json(value: &str) -> Option<String> {
        Some(serde_json::to_string(value).unwrap())
    }

    fn int_json(value: i64) -> Option<String> {
        Some(value.to_string())
    }

    #[test]
    fn apply_remote_changes_merges_transaction_graph_and_lww_conflicts() {
        let conn = memory_conn();
        let inst = "0193c9f2-a1b4-7000-8000-000000000401";
        let acc = "0193c9f2-a1b4-7000-8000-000000000402";
        let tx = "0193c9f2-a1b4-7000-8000-000000000403";
        let h_ins = "001766148000000-0001-dev-phone";
        let h_acc = "001766148000000-0002-dev-phone";
        let h_tx = "001766148000000-0003-dev-phone";
        let origin = "dev-phone";
        let batch = vec![
            change(h_ins, "institutions", inst, "name", str_json("BPI"), origin),
            change(h_ins, "institutions", inst, "kind", str_json("bank"), origin),
            change(h_ins, "institutions", inst, "logo_mode", str_json("none"), origin),
            change(h_acc, "accounts", acc, "institution_id", str_json(inst), origin),
            change(h_acc, "accounts", acc, "name", str_json("Savings"), origin),
            change(h_acc, "accounts", acc, "account_type", str_json("savings"), origin),
            change(h_acc, "accounts", acc, "currency_code", str_json("PHP"), origin),
            change(
                h_acc,
                "accounts",
                acc,
                "opening_balance_date",
                int_json(1_766_148_000_000),
                origin,
            ),
            change(h_tx, "transactions", tx, "account_id", str_json(acc), origin),
            change(h_tx, "transactions", tx, "kind", str_json("expense"), origin),
            change(h_tx, "transactions", tx, "amount_minor", int_json(18_500), origin),
            change(h_tx, "transactions", tx, "currency_code", str_json("PHP"), origin),
            change(
                h_tx,
                "transactions",
                tx,
                "occurred_at",
                int_json(1_766_148_000_000),
                origin,
            ),
            change(h_tx, "transactions", tx, "merchant", str_json("Cafe"), origin),
            change(h_tx, "transactions", tx, "title", str_json("Mobile Coffee"), origin),
        ];
        let summary = apply_remote_changes(&conn, &batch).expect("apply batch");
        assert_eq!(summary.accepted_changes, batch.len());
        assert_eq!(summary.new_rows, 3);
        let title: String = conn
            .query_row(
                "SELECT title FROM transactions WHERE id = ?1",
                params![tx],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(title, "Mobile Coffee");
        let history_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM hlc_changes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(history_count, 15);

        let h_desktop = "001766148002000-0000-dev-desktop";
        let h_phone_old = "001766148001500-0000-dev-phone";
        apply_remote_changes(
            &conn,
            &[change(
                h_desktop,
                "transactions",
                tx,
                "title",
                str_json("Desktop Wins"),
                "dev-desktop",
            )],
        )
        .unwrap();
        let older = apply_remote_changes(
            &conn,
            &[change(
                h_phone_old,
                "transactions",
                tx,
                "title",
                str_json("Mobile Loses"),
                origin,
            )],
        )
        .unwrap();
        assert_eq!(older.accepted_changes, 1);
        assert_eq!(older.conflicts_resolved, 1);
        let (title, updated): (String, String) = conn
            .query_row(
                "SELECT title, updated_hlc FROM transactions WHERE id = ?1",
                params![tx],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(title, "Desktop Wins");
        assert_eq!(updated, h_desktop);

        let duplicate = apply_remote_changes(&conn, &batch).unwrap();
        assert_eq!(duplicate.accepted_changes, 0);
        assert_eq!(duplicate.conflicts_resolved, 0);
    }

    #[test]
    fn apply_remote_changes_completes_a_split_new_row_across_batches() {
        let conn = memory_conn();
        let id = "0193c9f2-a1b4-7000-8000-000000000404";
        let h = "001766148003000-0000-dev-phone";
        let first = apply_remote_changes(
            &conn,
            &[change(h, "institutions", id, "name", str_json("Partial"), "dev-phone")],
        )
        .unwrap();
        assert_eq!(first.accepted_changes, 1);
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM institutions WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);

        apply_remote_changes(
            &conn,
            &[
                change(h, "institutions", id, "kind", str_json("bank"), "dev-phone"),
                change(h, "institutions", id, "logo_mode", str_json("none"), "dev-phone"),
            ],
        )
        .unwrap();
        let (name, kind, archived): (String, String, i64) = conn
            .query_row(
                "SELECT name, kind, is_archived FROM institutions WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((name.as_str(), kind.as_str(), archived), ("Partial", "bank", 0));
    }

    #[test]
    fn pull_changes_returns_complete_hlc_groups_at_page_boundary() {
        let conn = memory_conn();
        let id = "0193c9f2-a1b4-7000-8000-000000000405";
        let h1 = "001766148004000-0000-dev-phone";
        let h2 = "001766148005000-0000-dev-phone";
        let batch = vec![
            change(h1, "institutions", id, "name", str_json("BPI"), "dev-phone"),
            change(h1, "institutions", id, "kind", str_json("bank"), "dev-phone"),
            change(h1, "institutions", id, "logo_mode", str_json("none"), "dev-phone"),
            change(h1, "institutions", id, "short_name", str_json("BPI"), "dev-phone"),
            change(h1, "institutions", id, "brand_color", str_json("#8B0000"), "dev-phone"),
            change(h2, "institutions", id, "name", str_json("Renamed"), "dev-phone"),
        ];
        apply_remote_changes(&conn, &batch).unwrap();

        let (page1, more1) = pull_changes(&conn, None, 2).unwrap();
        assert_eq!(page1.len(), 5);
        assert!(page1.iter().all(|c| c.hlc == h1));
        assert!(more1);

        let last_hlc = page1.last().unwrap().hlc.clone();
        let (page2, more2) = pull_changes(&conn, Some(&last_hlc), 2).unwrap();
        assert_eq!(page2.len(), 1);
        assert_eq!(page2[0].hlc, h2);
        assert!(!more2);
    }
}
