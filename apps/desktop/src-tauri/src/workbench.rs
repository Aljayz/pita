use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{quote_ident, sync_table_entry};

type RowValues = BTreeMap<String, SqlValue>;

// ---------------------------------------------------------------------------
// HLC clock and local mutation outbox
// ---------------------------------------------------------------------------

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_device_id(device_id: &str) -> String {
    let mut id: String = device_id
        .to_lowercase()
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() {
                ch
            } else {
                '-'
            }
        })
        .collect();
    id = id.trim_matches('-').chars().take(64).collect();
    if id.is_empty() || !(id.as_bytes()[0].is_ascii_lowercase() || id.as_bytes()[0].is_ascii_digit())
    {
        format!(
            "desktop-{}",
            if id.is_empty() { "pita" } else { id.as_str() }
        )
    } else {
        id
    }
}

fn parse_hlc_prefix(hlc: &str) -> Option<(u64, u32)> {
    let mut parts = hlc.splitn(3, '-');
    let wall = parts.next()?.parse::<u64>().ok()?;
    let counter = parts.next()?;
    if counter.is_empty() || counter.len() > 4 {
        return None;
    }
    u32::from_str_radix(counter, 16)
        .ok()
        .map(|parsed| (wall, parsed))
}

pub fn next_hlc(conn: &Connection, device_id: &str) -> Result<String, String> {
    let device = normalize_device_id(device_id);
    let now = now_ms().max(0) as u64;
    let previous: Option<String> = conn
        .query_row("SELECT MAX(hlc) FROM hlc_changes", [], |row| {
            row.get::<_, Option<String>>(0)
        })
        .map_err(|error| format!("failed to read local HLC: {error}"))?;
    let (wall, counter) = match previous.as_deref().and_then(parse_hlc_prefix) {
        Some((prev_wall, prev_counter)) => {
            if now > prev_wall {
                (now, 0u32)
            } else {
                let mut next_counter = prev_counter + 1;
                let mut next_wall = prev_wall;
                if next_counter > 0xffff {
                    next_wall += 1;
                    next_counter = 0;
                }
                (next_wall, next_counter)
            }
        }
        None => (now, 0u32),
    };
    Ok(format!("{:015}-{:04x}-{}", wall, counter, device))
}

fn generate_uuid_v7() -> Result<String, String> {
    let timestamp = now_ms().max(0) as u128;
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| format!("failed to generate id: {error}"))?;
    bytes[0] = ((timestamp >> 40) & 0xff) as u8;
    bytes[1] = ((timestamp >> 32) & 0xff) as u8;
    bytes[2] = ((timestamp >> 24) & 0xff) as u8;
    bytes[3] = ((timestamp >> 16) & 0xff) as u8;
    bytes[4] = ((timestamp >> 8) & 0xff) as u8;
    bytes[5] = (timestamp & 0xff) as u8;
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

fn value_to_json(value: &SqlValue) -> Result<Option<String>, String> {
    match value {
        SqlValue::Null => Ok(None),
        SqlValue::Integer(number) => Ok(Some(number.to_string())),
        SqlValue::Real(number) => {
            if !number.is_finite() {
                return Err("cannot sync non-finite numeric value".to_string());
            }
            serde_json::to_string(number)
                .map(Some)
                .map_err(|error| error.to_string())
        }
        SqlValue::Text(text) => serde_json::to_string(text)
            .map(Some)
            .map_err(|error| error.to_string()),
        SqlValue::Blob(_) => Err("BLOB columns are never written to hlc_changes".to_string()),
    }
}

fn validate_values_for_table(
    table_name: &str,
    values: &RowValues,
) -> Result<(&'static str, &'static [&'static str]), String> {
    let (pk, sync_columns) = sync_table_entry(table_name)
        .ok_or_else(|| format!("Unknown or non-syncable table: {table_name}"))?;
    for key in values.keys() {
        if key == pk {
            continue;
        }
        if key == "updated_hlc" {
            return Err("updated_hlc is managed by local mutations".to_string());
        }
        if !sync_columns.contains(&key.as_str()) {
            return Err(format!(
                "Unknown or non-syncable column {key} on table {table_name}"
            ));
        }
    }
    Ok((pk, sync_columns))
}

fn record_local_delta(
    conn: &Connection,
    device_id: &str,
    table_name: &str,
    row_id: &str,
    column_name: &str,
    value_json: Option<String>,
    hlc: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO hlc_changes (hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)",
        params![
            hlc,
            table_name,
            row_id,
            column_name,
            value_json,
            normalize_device_id(device_id)
        ],
    )
    .map_err(|error| format!("failed to append hlc_changes for {table_name}.{column_name}: {error}"))?;
    Ok(())
}

pub fn insert_local_row_raw(
    conn: &Connection,
    device_id: &str,
    table_name: &str,
    values: &RowValues,
) -> Result<String, String> {
    let (pk, sync_columns) = validate_values_for_table(table_name, values)?;
    let row_id = match values.get(pk) {
        Some(SqlValue::Text(text)) if !text.trim().is_empty() => text.clone(),
        _ => return Err(format!("Row is missing primary key {pk}")),
    };
    let hlc = next_hlc(conn, device_id)?;

    let mut insert_columns = vec![pk.to_string()];
    let mut insert_values = vec![values.get(pk).cloned().unwrap_or(SqlValue::Null)];
    for column in sync_columns {
        if let Some(value) = values.get(*column) {
            insert_columns.push((*column).to_string());
            insert_values.push(value.clone());
        }
    }
    insert_columns.push("updated_hlc".to_string());
    insert_values.push(SqlValue::Text(hlc.clone()));
    let placeholders = (1..=insert_values.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    let column_list = insert_columns
        .iter()
        .map(|column| quote_ident(column))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "INSERT INTO {} ({column_list}) VALUES ({placeholders})",
        quote_ident(table_name)
    );
    conn.execute(&sql, params_from_iter(insert_values.iter()))
        .map_err(|error| format!("failed to insert into {table_name}: {error}"))?;

    let select_columns = sync_columns
        .iter()
        .map(|column| quote_ident(column))
        .collect::<Vec<_>>()
        .join(", ");
    let read_sql = format!(
        "SELECT {select_columns} FROM {} WHERE {} = ?1",
        quote_ident(table_name),
        quote_ident(pk)
    );
    let stored_values: Vec<SqlValue> = {
        let mut stmt = conn
            .prepare(&read_sql)
            .map_err(|error| format!("failed to read back {table_name}: {error}"))?;
        let mut rows = stmt
            .query(params![row_id])
            .map_err(|error| format!("failed to read back {table_name}: {error}"))?;
        let Some(row) = rows
            .next()
            .map_err(|error| format!("failed to read back {table_name}: {error}"))?
        else {
            return Err(format!("Inserted {table_name} row {row_id} was not found"));
        };
        let mut collected = Vec::with_capacity(sync_columns.len());
        for index in 0..sync_columns.len() {
            collected.push(
                row.get::<_, SqlValue>(index)
                    .map_err(|error| format!("failed to read back {table_name}: {error}"))?,
            );
        }
        collected
    };

    for (index, column) in sync_columns.iter().enumerate() {
        let value_json = value_to_json(&stored_values[index])?;
        record_local_delta(
            conn,
            device_id,
            table_name,
            &row_id,
            column,
            value_json,
            &hlc,
        )?;
    }
    Ok(hlc)
}

pub fn insert_local_row(
    conn: &Connection,
    device_id: &str,
    table_name: &str,
    values: &RowValues,
) -> Result<String, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let hlc = insert_local_row_raw(&tx, device_id, table_name, values)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(hlc)
}

pub struct UpdateOutcome {
    pub hlc: String,
    pub changed_columns: Vec<String>,
}

pub fn update_local_row_raw(
    conn: &Connection,
    device_id: &str,
    table_name: &str,
    row_id: &str,
    changes: &RowValues,
) -> Result<UpdateOutcome, String> {
    let (pk, sync_columns) = validate_values_for_table(table_name, changes)?;
    if changes.is_empty() {
        return Err("No changed columns to update".to_string());
    }
    for key in changes.keys() {
        if key == pk {
            return Err(format!("Cannot update primary key {pk} via update_local_row"));
        }
    }
    let exists: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT 1 FROM {} WHERE {} = ?1",
                quote_ident(table_name),
                quote_ident(pk)
            ),
            params![row_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to look up {table_name} row: {error}"))?;
    if exists.is_none() {
        return Err(format!("{table_name} row {row_id} was not found"));
    }

    let hlc = next_hlc(conn, device_id)?;
    let mut assignments = Vec::new();
    let mut update_values: Vec<SqlValue> = Vec::new();
    for (column, value) in changes {
        assignments.push(format!("{} = ?", quote_ident(column)));
        update_values.push(value.clone());
    }
    assignments.push("\"updated_hlc\" = ?".to_string());
    update_values.push(SqlValue::Text(hlc.clone()));
    update_values.push(SqlValue::Text(row_id.to_string()));
    let sql = format!(
        "UPDATE {} SET {} WHERE {} = ?",
        quote_ident(table_name),
        assignments.join(", "),
        quote_ident(pk)
    );
    conn.execute(&sql, params_from_iter(update_values.iter()))
        .map_err(|error| format!("failed to update {table_name}: {error}"))?;

    let mut changed_columns = Vec::new();
    for (column, value) in changes {
        if !sync_columns.contains(&column.as_str()) {
            return Err(format!(
                "Unknown or non-syncable column {column} on table {table_name}"
            ));
        }
        record_local_delta(
            conn,
            device_id,
            table_name,
            row_id,
            column,
            value_to_json(value)?,
            &hlc,
        )?;
        changed_columns.push(column.clone());
    }
    Ok(UpdateOutcome {
        hlc,
        changed_columns,
    })
}

// ---------------------------------------------------------------------------
// Input validation helpers
// ---------------------------------------------------------------------------

fn text_value(value: impl Into<String>) -> SqlValue {
    SqlValue::Text(value.into())
}

fn optional_text_value(value: Option<String>) -> SqlValue {
    match value {
        Some(text) => SqlValue::Text(text),
        None => SqlValue::Null,
    }
}

fn int_value(value: i64) -> SqlValue {
    SqlValue::Integer(value)
}

fn required_text(value: &str, max_chars: usize, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} is required."));
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "{label} is too long (max {max_chars} characters)."
        ));
    }
    Ok(trimmed.to_string())
}

fn optional_text(
    value: Option<String>,
    max_chars: usize,
    label: &str,
) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "{label} is too long (max {max_chars} characters)."
        ));
    }
    Ok(Some(trimmed.to_string()))
}

fn clean_tags(value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let mut tags: Vec<String> = Vec::new();
    for part in raw.split(',') {
        let tag = part.trim();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > 40 {
            return Err("Each tag must be 40 characters or fewer.".to_string());
        }
        if !tags.iter().any(|existing| existing.eq_ignore_ascii_case(tag)) {
            tags.push(tag.to_string());
        }
    }
    if tags.is_empty() {
        return Ok(None);
    }
    if tags.len() > 20 {
        return Err("Use at most 20 tags.".to_string());
    }
    let joined = tags.join(",");
    if joined.chars().count() > 500 {
        return Err("Tags are too long (max 500 characters).".to_string());
    }
    Ok(Some(joined))
}

fn clean_currency(value: &str) -> Result<String, String> {
    let code = value.trim().to_uppercase();
    if code.len() != 3 || !code.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return Err("Currency must be a 3-letter ISO-4217 code, e.g. PHP or USD.".to_string());
    }
    Ok(code)
}

fn clean_ymd(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return Err(format!("{label} must use YYYY-MM-DD."));
    }
    let month: u32 = trimmed[5..7].parse().unwrap_or(0);
    let day: u32 = trimmed[8..10].parse().unwrap_or(0);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(format!("{label} is not a valid calendar date."));
    }
    Ok(trimmed.to_string())
}

fn clean_hhmm(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 2 || byte.is_ascii_digit())
    {
        return Err("Reminder time must use HH:MM.".to_string());
    }
    let hour: u32 = trimmed[0..2].parse().unwrap_or(99);
    let minute: u32 = trimmed[3..5].parse().unwrap_or(99);
    if hour > 23 || minute > 59 {
        return Err("Reminder time must use a valid 24-hour time.".to_string());
    }
    Ok(trimmed.to_string())
}

fn ensure_account_exists(conn: &Connection, account_id: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT currency_code FROM accounts WHERE id = ?1 AND deleted_at IS NULL",
        params![account_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| format!("failed to read account: {error}"))?
    .ok_or_else(|| "Select an existing account.".to_string())
}

fn ensure_category_exists(conn: &Connection, category_id: &str) -> Result<(), String> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM categories WHERE id = ?1 AND deleted_at IS NULL",
            params![category_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read category: {error}"))?;
    exists
        .map(|_| ())
        .ok_or_else(|| "Select an existing category.".to_string())
}

// ---------------------------------------------------------------------------
// Accounts and categories
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub institution_id: String,
    pub institution_name: String,
    pub institution_kind: String,
    pub brand_color: Option<String>,
    pub name: String,
    pub account_type: String,
    pub currency_code: String,
    pub opening_balance_minor: i64,
    pub balance_minor: i64,
    pub include_in_net_worth: i64,
    pub sort_order: i64,
}

pub fn list_accounts(conn: &Connection) -> Result<Vec<AccountView>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.institution_id, i.name, i.kind, i.brand_color, a.name, a.account_type, \
                    a.currency_code, a.opening_balance_minor, a.include_in_net_worth, a.sort_order, \
                    COALESCE(a.opening_balance_minor, 0) + COALESCE(( \
                      SELECT SUM(CASE t.kind \
                        WHEN 'income' THEN t.amount_minor \
                        WHEN 'transfer_in' THEN t.amount_minor \
                        WHEN 'expense' THEN -t.amount_minor \
                        WHEN 'transfer_out' THEN -t.amount_minor \
                        ELSE 0 END) \
                      FROM transactions t \
                      WHERE t.account_id = a.id AND t.deleted_at IS NULL), 0) AS balance_minor \
             FROM accounts a \
             JOIN institutions i ON i.id = a.institution_id \
             WHERE a.deleted_at IS NULL AND i.deleted_at IS NULL \
             ORDER BY a.sort_order ASC, a.name COLLATE NOCASE ASC",
        )
        .map_err(|error| format!("failed to prepare accounts query: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(AccountView {
                id: row.get(0)?,
                institution_id: row.get(1)?,
                institution_name: row.get(2)?,
                institution_kind: row.get(3)?,
                brand_color: row.get(4)?,
                name: row.get(5)?,
                account_type: row.get(6)?,
                currency_code: row.get(7)?,
                opening_balance_minor: row.get(8)?,
                include_in_net_worth: row.get(9)?,
                sort_order: row.get(10)?,
                balance_minor: row.get(11)?,
            })
        })
        .map_err(|error| format!("failed to query accounts: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read accounts: {error}"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountInput {
    pub institution_name: String,
    pub institution_kind: String,
    pub account_name: String,
    pub account_type: String,
    pub currency_code: String,
    pub opening_balance_minor: i64,
    #[serde(default)]
    pub include_in_net_worth: Option<bool>,
}

const INSTITUTION_KINDS: [&str; 6] = ["bank", "ewallet", "cash", "credit", "investment", "other"];
const ACCOUNT_TYPES: [&str; 6] = [
    "checking",
    "savings",
    "ewallet",
    "cash",
    "credit_card",
    "loan",
];

pub fn create_account(
    conn: &Connection,
    device_id: &str,
    input: CreateAccountInput,
) -> Result<String, String> {
    let institution_name = required_text(&input.institution_name, 120, "Institution name")?;
    let account_name = required_text(&input.account_name, 120, "Account name")?;
    let institution_kind = input.institution_kind.trim();
    if !INSTITUTION_KINDS.contains(&institution_kind) {
        return Err("Choose a valid institution kind.".to_string());
    }
    let account_type = input.account_type.trim();
    if !ACCOUNT_TYPES.contains(&account_type) {
        return Err("Choose a valid account type.".to_string());
    }
    let currency_code = clean_currency(&input.currency_code)?;
    let include_in_net_worth = if input.include_in_net_worth.unwrap_or(true) {
        1
    } else {
        0
    };

    let institution_id = generate_uuid_v7()?;
    let account_id = generate_uuid_v7()?;
    let opening_date = now_ms();

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;

    let mut institution = RowValues::new();
    institution.insert("id".to_string(), text_value(&institution_id));
    institution.insert("name".to_string(), text_value(&institution_name));
    institution.insert("kind".to_string(), text_value(institution_kind));
    institution.insert("logo_mode".to_string(), text_value("none"));
    insert_local_row_raw(&tx, device_id, "institutions", &institution)?;

    let mut account = RowValues::new();
    account.insert("id".to_string(), text_value(&account_id));
    account.insert(
        "institution_id".to_string(),
        text_value(&institution_id),
    );
    account.insert("name".to_string(), text_value(&account_name));
    account.insert("account_type".to_string(), text_value(account_type));
    account.insert("currency_code".to_string(), text_value(&currency_code));
    account.insert(
        "opening_balance_minor".to_string(),
        int_value(input.opening_balance_minor),
    );
    account.insert("opening_balance_date".to_string(), int_value(opening_date));
    account.insert(
        "include_in_net_worth".to_string(),
        int_value(include_in_net_worth),
    );
    account.insert("sort_order".to_string(), int_value(0));
    insert_local_row_raw(&tx, device_id, "accounts", &account)?;

    tx.commit().map_err(|error| error.to_string())?;
    Ok(account_id)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryView {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub direction: String,
    pub icon_name: String,
    pub color_hex: String,
    pub sort_order: i64,
}

pub fn list_categories(conn: &Connection) -> Result<Vec<CategoryView>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, name, direction, icon_name, color_hex, sort_order \
             FROM categories WHERE deleted_at IS NULL \
             ORDER BY sort_order ASC, name COLLATE NOCASE ASC",
        )
        .map_err(|error| format!("failed to prepare categories query: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CategoryView {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
                direction: row.get(3)?,
                icon_name: row.get(4)?,
                color_hex: row.get(5)?,
                sort_order: row.get(6)?,
            })
        })
        .map_err(|error| format!("failed to query categories: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read categories: {error}"))
}

// ---------------------------------------------------------------------------
// Transactions, splits, tags, receipts
// ---------------------------------------------------------------------------

const TRANSACTION_SELECT: &str = "SELECT t.id, t.account_id, a.name AS account_name, t.category_id, \
    c.name AS category_name, c.color_hex AS category_color, t.kind, t.amount_minor, \
    COALESCE(t.currency_code, a.currency_code) AS currency_code, t.occurred_at, t.merchant, \
    t.title, t.notes, t.tags, t.status, \
    (SELECT tr.media_sha256 FROM transaction_receipts tr \
      WHERE tr.transaction_id = t.id AND tr.deleted_at IS NULL \
      ORDER BY tr.page_index ASC, tr.updated_hlc DESC LIMIT 1) AS receipt_sha256 \
    FROM transactions t \
    JOIN accounts a ON a.id = t.account_id \
    LEFT JOIN categories c ON c.id = t.category_id";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionView {
    pub id: String,
    pub account_id: String,
    pub account_name: String,
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub kind: String,
    pub amount_minor: i64,
    pub currency_code: String,
    pub occurred_at: i64,
    pub merchant: Option<String>,
    pub title: String,
    pub notes: Option<String>,
    pub tags: Option<String>,
    pub status: String,
    pub receipt_sha256: Option<String>,
}

fn map_transaction_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TransactionView> {
    Ok(TransactionView {
        id: row.get(0)?,
        account_id: row.get(1)?,
        account_name: row.get(2)?,
        category_id: row.get(3)?,
        category_name: row.get(4)?,
        category_color: row.get(5)?,
        kind: row.get(6)?,
        amount_minor: row.get(7)?,
        currency_code: row.get(8)?,
        occurred_at: row.get(9)?,
        merchant: row.get(10)?,
        title: row.get(11)?,
        notes: row.get(12)?,
        tags: row.get(13)?,
        status: row.get(14)?,
        receipt_sha256: row.get(15)?,
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionFilter {
    pub search: Option<String>,
    pub account_id: Option<String>,
    pub category_id: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionPage {
    pub rows: Vec<TransactionView>,
    pub has_more: bool,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

fn escape_like(term: &str) -> String {
    format!(
        "%{}%",
        term.replace('!', "!!").replace('%', "!%").replace('_', "!_")
    )
}

pub fn list_transactions(
    conn: &Connection,
    filter: TransactionFilter,
) -> Result<TransactionPage, String> {
    let limit = filter.limit.unwrap_or(100).clamp(1, 500);
    let offset = filter.offset.unwrap_or(0).max(0);
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|term| !term.is_empty());
    let account_id = filter
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let category_id = filter
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());

    let mut where_clause = " WHERE t.deleted_at IS NULL AND a.deleted_at IS NULL".to_string();
    let mut params_list: Vec<SqlValue> = Vec::new();
    if let Some(term) = search {
        let pattern = escape_like(term);
        where_clause.push_str(
            " AND (t.title LIKE ? ESCAPE '!' OR COALESCE(t.merchant, '') LIKE ? ESCAPE '!' \
               OR COALESCE(t.notes, '') LIKE ? ESCAPE '!' OR COALESCE(t.tags, '') LIKE ? ESCAPE '!')",
        );
        for _ in 0..4 {
            params_list.push(SqlValue::Text(pattern.clone()));
        }
    }
    if let Some(account) = account_id {
        where_clause.push_str(" AND t.account_id = ?");
        params_list.push(SqlValue::Text(account.to_string()));
    }
    if let Some(category) = category_id {
        where_clause.push_str(" AND t.category_id = ?");
        params_list.push(SqlValue::Text(category.to_string()));
    }

    let count_sql = format!(
        "SELECT COUNT(*) FROM transactions t JOIN accounts a ON a.id = t.account_id{where_clause}"
    );
    let total: i64 = conn
        .query_row(&count_sql, params_from_iter(params_list.iter()), |row| {
            row.get(0)
        })
        .map_err(|error| format!("failed to count transactions: {error}"))?;

    let page_sql = format!(
        "{TRANSACTION_SELECT}{where_clause} ORDER BY t.occurred_at DESC, t.id DESC LIMIT ? OFFSET ?"
    );
    let mut page_params = params_list.clone();
    page_params.push(SqlValue::Integer(limit + 1));
    page_params.push(SqlValue::Integer(offset));
    let mut stmt = conn
        .prepare(&page_sql)
        .map_err(|error| format!("failed to prepare ledger query: {error}"))?;
    let rows = stmt
        .query_map(params_from_iter(page_params.iter()), map_transaction_row)
        .map_err(|error| format!("failed to query ledger: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read ledger: {error}"))?;
    let has_more = rows.len() as i64 > limit;
    let mut page_rows = rows;
    if has_more {
        page_rows.truncate(limit as usize);
    }
    Ok(TransactionPage {
        rows: page_rows,
        has_more,
        total,
        limit,
        offset,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionItemView {
    pub id: String,
    pub transaction_id: String,
    pub name: String,
    pub amount_minor: i64,
    pub category_id: Option<String>,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionDetail {
    pub transaction: TransactionView,
    pub items: Vec<TransactionItemView>,
    pub receipt_sha256: Option<String>,
}

pub fn get_transaction_detail(conn: &Connection, id: &str) -> Result<TransactionDetail, String> {
    let sql = format!(
        "{TRANSACTION_SELECT} WHERE t.id = ?1 AND t.deleted_at IS NULL AND a.deleted_at IS NULL"
    );
    let transaction = conn
        .query_row(&sql, params![id], map_transaction_row)
        .optional()
        .map_err(|error| format!("failed to read transaction: {error}"))?
        .ok_or_else(|| "Transaction not found or already deleted.".to_string())?;

    let mut item_stmt = conn
        .prepare(
            "SELECT id, transaction_id, name, line_total_minor, category_id, sort_order \
             FROM transaction_items WHERE transaction_id = ?1 AND deleted_at IS NULL \
             ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|error| format!("failed to prepare split query: {error}"))?;
    let items = item_stmt
        .query_map(params![id], |row| {
            Ok(TransactionItemView {
                id: row.get(0)?,
                transaction_id: row.get(1)?,
                name: row.get(2)?,
                amount_minor: row.get(3)?,
                category_id: row.get(4)?,
                sort_order: row.get(5)?,
            })
        })
        .map_err(|error| format!("failed to query splits: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read splits: {error}"))?;

    Ok(TransactionDetail {
        receipt_sha256: transaction.receipt_sha256.clone(),
        transaction,
        items,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitItemInput {
    pub name: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub category_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionInput {
    pub account_id: String,
    #[serde(default)]
    pub category_id: Option<String>,
    pub kind: String,
    pub amount_minor: i64,
    pub occurred_at: i64,
    pub title: String,
    #[serde(default)]
    pub merchant: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub tags: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub items: Option<Vec<SplitItemInput>>,
}

const TRANSACTION_KINDS: [&str; 2] = ["expense", "income"];
const TRANSACTION_STATUSES: [&str; 3] = ["pending", "cleared", "reconciled"];

struct ValidTransaction {
    account_id: String,
    category_id: Option<String>,
    kind: String,
    amount_minor: i64,
    occurred_at: i64,
    title: String,
    merchant: Option<String>,
    notes: Option<String>,
    tags: Option<String>,
    status: String,
}

fn validate_transaction(
    conn: &Connection,
    raw: &mut ValidTransaction,
) -> Result<(), String> {
    raw.account_id = raw.account_id.trim().to_string();
    ensure_account_exists(conn, &raw.account_id)?;
    if !TRANSACTION_KINDS.contains(&raw.kind.as_str()) {
        return Err("Transaction type must be expense or income.".to_string());
    }
    if raw.amount_minor < 0 {
        return Err("Amount must be zero or greater.".to_string());
    }
    if raw.amount_minor > 9_000_000_000_000_000 {
        return Err("Amount is too large.".to_string());
    }
    if raw.occurred_at < 0 {
        return Err("Transaction date is invalid.".to_string());
    }
    raw.title = required_text(&raw.title, 160, "Title")?;
    raw.merchant = optional_text(raw.merchant.take(), 120, "Merchant")?;
    raw.notes = optional_text(raw.notes.take(), 4000, "Notes")?;
    raw.tags = clean_tags(raw.tags.take())?;
    let category = raw
        .category_id
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let Some(category_id) = category else {
        return Err("Choose a category.".to_string());
    };
    ensure_category_exists(conn, &category_id)?;
    raw.category_id = Some(category_id);
    if !TRANSACTION_STATUSES.contains(&raw.status.as_str()) {
        return Err("Choose a valid transaction status.".to_string());
    }
    Ok(())
}

pub fn create_transaction(
    conn: &Connection,
    device_id: &str,
    input: TransactionInput,
) -> Result<String, String> {
    let mut validated = ValidTransaction {
        account_id: input.account_id,
        category_id: input.category_id,
        kind: input.kind.trim().to_string(),
        amount_minor: input.amount_minor,
        occurred_at: input.occurred_at,
        title: input.title,
        merchant: input.merchant,
        notes: input.notes,
        tags: input.tags,
        status: input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("cleared")
            .to_string(),
    };
    validate_transaction(conn, &mut validated)?;
    let currency_code = ensure_account_exists(conn, &validated.account_id)?;

    let mut items: Vec<(String, Option<String>, i64, usize)> = Vec::new();
    if let Some(raw_items) = input.items.as_ref() {
        if !raw_items.is_empty() {
            let mut sum: i64 = 0;
            for (index, item) in raw_items.iter().enumerate() {
                let name = required_text(&item.name, 120, "Split item name")?;
                if item.amount_minor < 0 {
                    return Err(format!("Split item {} cannot be negative.", index + 1));
                }
                sum = sum
                    .checked_add(item.amount_minor)
                    .ok_or_else(|| "Split total is too large.".to_string())?;
                let category_id = item
                    .category_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
                    .or_else(|| validated.category_id.clone());
                if let Some(category) = category_id.as_deref() {
                    ensure_category_exists(conn, category)?;
                }
                items.push((name, category_id, item.amount_minor, index));
            }
            if sum != validated.amount_minor {
                return Err(format!(
                    "Split totals ({sum}) must equal the transaction amount ({}).",
                    validated.amount_minor
                ));
            }
        }
    }

    let transaction_id = generate_uuid_v7()?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;

    let mut row = RowValues::new();
    row.insert("id".to_string(), text_value(&transaction_id));
    row.insert("account_id".to_string(), text_value(&validated.account_id));
    row.insert(
        "category_id".to_string(),
        optional_text_value(validated.category_id.clone()),
    );
    row.insert("kind".to_string(), text_value(&validated.kind));
    row.insert("amount_minor".to_string(), int_value(validated.amount_minor));
    row.insert("currency_code".to_string(), text_value(&currency_code));
    row.insert("occurred_at".to_string(), int_value(validated.occurred_at));
    row.insert(
        "merchant".to_string(),
        optional_text_value(validated.merchant.clone()),
    );
    row.insert("title".to_string(), text_value(&validated.title));
    row.insert(
        "notes".to_string(),
        optional_text_value(validated.notes.clone()),
    );
    row.insert(
        "tags".to_string(),
        optional_text_value(validated.tags.clone()),
    );
    row.insert("status".to_string(), text_value(&validated.status));
    insert_local_row_raw(&tx, device_id, "transactions", &row)?;

    for (name, category_id, amount_minor, sort_order) in &items {
        let item_id = generate_uuid_v7()?;
        let mut item = RowValues::new();
        item.insert("id".to_string(), text_value(&item_id));
        item.insert(
            "transaction_id".to_string(),
            text_value(&transaction_id),
        );
        item.insert(
            "category_id".to_string(),
            optional_text_value(category_id.clone()),
        );
        item.insert("name".to_string(), text_value(name));
        item.insert("quantity_milli".to_string(), int_value(1000));
        item.insert(
            "unit_price_minor".to_string(),
            int_value(*amount_minor),
        );
        item.insert(
            "line_total_minor".to_string(),
            int_value(*amount_minor),
        );
        item.insert("sort_order".to_string(), int_value(*sort_order as i64));
        insert_local_row_raw(&tx, device_id, "transaction_items", &item)?;
    }

    tx.commit().map_err(|error| error.to_string())?;
    Ok(transaction_id)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTransactionInput {
    pub account_id: Option<String>,
    pub category_id: Option<String>,
    pub kind: Option<String>,
    pub amount_minor: Option<i64>,
    pub occurred_at: Option<i64>,
    pub title: Option<String>,
    pub merchant: Option<String>,
    pub notes: Option<String>,
    pub tags: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateResult {
    pub id: String,
    pub hlc: String,
    pub changed_columns: Vec<String>,
}

struct ExistingTransaction {
    account_id: String,
    category_id: Option<String>,
    kind: String,
    amount_minor: i64,
    occurred_at: i64,
    title: String,
    merchant: Option<String>,
    notes: Option<String>,
    tags: Option<String>,
    status: String,
    updated_hlc: String,
}

pub fn update_transaction(
    conn: &Connection,
    device_id: &str,
    id: &str,
    input: UpdateTransactionInput,
) -> Result<UpdateResult, String> {
    let existing = conn
        .query_row(
            "SELECT account_id, category_id, kind, amount_minor, occurred_at, title, merchant, notes, tags, status, updated_hlc \
             FROM transactions WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| {
                Ok(ExistingTransaction {
                    account_id: row.get(0)?,
                    category_id: row.get(1)?,
                    kind: row.get(2)?,
                    amount_minor: row.get(3)?,
                    occurred_at: row.get(4)?,
                    title: row.get(5)?,
                    merchant: row.get(6)?,
                    notes: row.get(7)?,
                    tags: row.get(8)?,
                    status: row.get(9)?,
                    updated_hlc: row.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("failed to read transaction: {error}"))?
        .ok_or_else(|| "Transaction not found or already deleted.".to_string())?;

    let merged_account_id = input
        .account_id
        .unwrap_or_else(|| existing.account_id.clone());
    let merged_category_id = match input.category_id {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => existing.category_id.clone(),
    };
    let merged_kind = input.kind.unwrap_or_else(|| existing.kind.clone());
    let merged_amount = input.amount_minor.unwrap_or(existing.amount_minor);
    let merged_occurred = input.occurred_at.unwrap_or(existing.occurred_at);
    let merged_title = input.title.unwrap_or_else(|| existing.title.clone());
    let merged_merchant = input.merchant.or_else(|| existing.merchant.clone());
    let merged_notes = input.notes.or_else(|| existing.notes.clone());
    let merged_tags = input.tags.or_else(|| existing.tags.clone());
    let merged_status = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(existing.status.as_str())
        .to_string();

    let mut validated = ValidTransaction {
        account_id: merged_account_id,
        category_id: merged_category_id,
        kind: merged_kind.trim().to_string(),
        amount_minor: merged_amount,
        occurred_at: merged_occurred,
        title: merged_title,
        merchant: merged_merchant,
        notes: merged_notes,
        tags: merged_tags,
        status: merged_status,
    };
    validate_transaction(conn, &mut validated)?;
    let currency_code = ensure_account_exists(conn, &validated.account_id)?;

    let mut changes = RowValues::new();
    if validated.account_id != existing.account_id
        || existing_currency_differs(conn, id, &currency_code)?
    {
        changes.insert("account_id".to_string(), text_value(&validated.account_id));
        changes.insert("currency_code".to_string(), text_value(&currency_code));
    }
    if validated.category_id != existing.category_id {
        changes.insert(
            "category_id".to_string(),
            optional_text_value(validated.category_id.clone()),
        );
    }
    if validated.kind != existing.kind {
        changes.insert("kind".to_string(), text_value(&validated.kind));
    }
    if validated.amount_minor != existing.amount_minor {
        changes.insert("amount_minor".to_string(), int_value(validated.amount_minor));
    }
    if validated.occurred_at != existing.occurred_at {
        changes.insert("occurred_at".to_string(), int_value(validated.occurred_at));
    }
    if validated.title != existing.title {
        changes.insert("title".to_string(), text_value(&validated.title));
    }
    if validated.merchant != existing.merchant {
        changes.insert(
            "merchant".to_string(),
            optional_text_value(validated.merchant.clone()),
        );
    }
    if validated.notes != existing.notes {
        changes.insert(
            "notes".to_string(),
            optional_text_value(validated.notes.clone()),
        );
    }
    if validated.tags != existing.tags {
        changes.insert(
            "tags".to_string(),
            optional_text_value(validated.tags.clone()),
        );
    }
    if validated.status != existing.status {
        changes.insert("status".to_string(), text_value(&validated.status));
    }

    if changes.is_empty() {
        return Ok(UpdateResult {
            id: id.to_string(),
            hlc: existing.updated_hlc,
            changed_columns: Vec::new(),
        });
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let outcome = update_local_row_raw(&tx, device_id, "transactions", id, &changes)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(UpdateResult {
        id: id.to_string(),
        hlc: outcome.hlc,
        changed_columns: outcome.changed_columns,
    })
}

fn existing_currency_differs(
    conn: &Connection,
    transaction_id: &str,
    next_currency_code: &str,
) -> Result<bool, String> {
    let current: Option<String> = conn
        .query_row(
            "SELECT currency_code FROM transactions WHERE id = ?1",
            params![transaction_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|error| format!("failed to read transaction currency: {error}"))?
        .flatten();
    Ok(current.as_deref() != Some(next_currency_code))
}

pub fn delete_transaction(
    conn: &Connection,
    device_id: &str,
    id: &str,
) -> Result<UpdateResult, String> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM transactions WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read transaction: {error}"))?;
    if exists.is_none() {
        return Err("Transaction not found or already deleted.".to_string());
    }
    let deleted_at = now_ms();
    let mut changes = RowValues::new();
    changes.insert("deleted_at".to_string(), int_value(deleted_at));
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let outcome = update_local_row_raw(&tx, device_id, "transactions", id, &changes)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(UpdateResult {
        id: id.to_string(),
        hlc: outcome.hlc,
        changed_columns: outcome.changed_columns,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkCategoryResult {
    pub updated_count: usize,
}

pub fn bulk_assign_category(
    conn: &Connection,
    device_id: &str,
    transaction_ids: Vec<String>,
    category_id: &str,
) -> Result<BulkCategoryResult, String> {
    let target_category = category_id.trim();
    ensure_category_exists(conn, target_category)?;
    let mut unique_ids: Vec<String> = Vec::new();
    for id in transaction_ids {
        let trimmed = id.trim().to_string();
        if !trimmed.is_empty() && !unique_ids.contains(&trimmed) {
            unique_ids.push(trimmed);
        }
    }
    if unique_ids.is_empty() {
        return Ok(BulkCategoryResult { updated_count: 0 });
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut updated_count = 0usize;
    for id in unique_ids {
        let current: Option<Option<String>> = tx
            .query_row(
                "SELECT category_id FROM transactions WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to read transaction: {error}"))?;
        let Some(current_category) = current else {
            continue;
        };
        if current_category.as_deref() == Some(target_category) {
            continue;
        }
        let mut changes = RowValues::new();
        changes.insert(
            "category_id".to_string(),
            text_value(target_category),
        );
        update_local_row_raw(&tx, device_id, "transactions", &id, &changes)?;
        updated_count += 1;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(BulkCategoryResult { updated_count })
}

// ---------------------------------------------------------------------------
// Budgets and envelope allocations
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrencyAmount {
    pub currency_code: String,
    pub amount_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetAllocationView {
    pub id: String,
    pub budget_id: String,
    pub category_id: String,
    pub category_name: String,
    pub category_color: String,
    pub limit_minor: i64,
    pub alert_threshold_pct: i64,
    pub sort_order: i64,
    pub spent_by_currency: Vec<CurrencyAmount>,
    pub previous_spent_by_currency: Vec<CurrencyAmount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetView {
    pub id: String,
    pub name: String,
    pub period_type: String,
    pub start_day: i64,
    pub currency_code: String,
    pub rollover_enabled: i64,
    pub total_limit_minor: Option<i64>,
    pub allocations: Vec<BudgetAllocationView>,
}

pub fn list_budgets(
    conn: &Connection,
    period_start_ms: i64,
    period_end_ms: i64,
    previous_start_ms: i64,
    previous_end_ms: i64,
) -> Result<Vec<BudgetView>, String> {
    if period_end_ms <= period_start_ms {
        return Err("Budget period end must be after start.".to_string());
    }
    if previous_end_ms <= previous_start_ms {
        return Err("Previous budget period end must be after start.".to_string());
    }
    let mut budget_stmt = conn
        .prepare(
            "SELECT id, name, period_type, start_day, currency_code, rollover_enabled, total_limit_minor \
             FROM budgets WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC",
        )
        .map_err(|error| format!("failed to prepare budgets query: {error}"))?;
    let budgets_raw = budget_stmt
        .query_map([], |row| {
            Ok(BudgetView {
                id: row.get(0)?,
                name: row.get(1)?,
                period_type: row.get(2)?,
                start_day: row.get(3)?,
                currency_code: row.get(4)?,
                rollover_enabled: row.get(5)?,
                total_limit_minor: row.get(6)?,
                allocations: Vec::new(),
            })
        })
        .map_err(|error| format!("failed to query budgets: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read budgets: {error}"))?;

    let mut allocation_stmt = conn
        .prepare(
            "SELECT ba.id, ba.budget_id, ba.category_id, c.name, c.color_hex, ba.limit_minor, \
                    ba.alert_threshold_pct, c.sort_order \
             FROM budget_allocations ba \
             JOIN categories c ON c.id = ba.category_id \
             WHERE ba.budget_id = ?1 AND ba.deleted_at IS NULL AND c.deleted_at IS NULL \
             ORDER BY c.sort_order ASC, c.name COLLATE NOCASE ASC",
        )
        .map_err(|error| format!("failed to prepare allocations query: {error}"))?;
    let mut spend_stmt = conn
        .prepare(
            "SELECT currency_code, SUM(amount_minor) FROM transactions \
             WHERE deleted_at IS NULL AND kind = 'expense' AND category_id = ?1 \
               AND occurred_at >= ?2 AND occurred_at < ?3 \
             GROUP BY currency_code ORDER BY currency_code ASC",
        )
        .map_err(|error| format!("failed to prepare allocation spend query: {error}"))?;
    let mut budgets = Vec::with_capacity(budgets_raw.len());
    for mut budget in budgets_raw {
        let allocation_rows = allocation_stmt
            .query_map(params![budget.id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(|error| format!("failed to query allocations: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to read allocations: {error}"))?;
        for (
            id,
            budget_id,
            category_id,
            category_name,
            category_color,
            limit_minor,
            alert_threshold_pct,
            sort_order,
        ) in allocation_rows
        {
            let spent_by_currency = spend_stmt
                .query_map(
                    params![category_id, period_start_ms, period_end_ms],
                    |row| {
                        Ok(CurrencyAmount {
                            currency_code: row.get(0)?,
                            amount_minor: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        })
                    },
                )
                .map_err(|error| format!("failed to query allocation spend: {error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("failed to read allocation spend: {error}"))?;
            let previous_spent_by_currency = spend_stmt
                .query_map(
                    params![category_id, previous_start_ms, previous_end_ms],
                    |row| {
                        Ok(CurrencyAmount {
                            currency_code: row.get(0)?,
                            amount_minor: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        })
                    },
                )
                .map_err(|error| format!("failed to query previous allocation spend: {error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("failed to read previous allocation spend: {error}"))?;
            budget.allocations.push(BudgetAllocationView {
                id,
                budget_id,
                category_id,
                category_name,
                category_color,
                limit_minor,
                alert_threshold_pct,
                sort_order,
                spent_by_currency,
                previous_spent_by_currency,
            });
        }
        budgets.push(budget);
    }
    Ok(budgets)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetAllocationInput {
    pub category_id: String,
    pub limit_minor: i64,
    #[serde(default)]
    pub alert_threshold_pct: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBudgetInput {
    pub name: String,
    pub period_type: String,
    #[serde(default)]
    pub start_day: Option<i64>,
    pub currency_code: String,
    #[serde(default)]
    pub rollover_enabled: Option<bool>,
    #[serde(default)]
    pub total_limit_minor: Option<i64>,
    pub allocations: Vec<BudgetAllocationInput>,
}

const BUDGET_PERIOD_TYPES: [&str; 6] = [
    "monthly",
    "biweekly",
    "weekly",
    "quarterly",
    "annual",
    "custom",
];

pub fn create_budget(
    conn: &Connection,
    device_id: &str,
    input: CreateBudgetInput,
) -> Result<String, String> {
    let name = required_text(&input.name, 120, "Budget name")?;
    let period_type = input.period_type.trim();
    if !BUDGET_PERIOD_TYPES.contains(&period_type) {
        return Err("Choose a valid budget period.".to_string());
    }
    let currency_code = clean_currency(&input.currency_code)?;
    let start_day = input.start_day.unwrap_or(1);
    let max_start_day = match period_type {
        "weekly" => 7,
        "biweekly" => 14,
        "monthly" | "quarterly" | "annual" => 31,
        _ => 366,
    };
    if !(1..=max_start_day).contains(&start_day) {
        return Err(format!(
            "Start day must be between 1 and {max_start_day} for {period_type} budgets."
        ));
    }
    if let Some(total_limit) = input.total_limit_minor {
        if total_limit < 0 {
            return Err("Total limit cannot be negative.".to_string());
        }
    }
    if input.allocations.is_empty() {
        return Err("Add at least one category envelope.".to_string());
    }
    let mut seen_categories: Vec<String> = Vec::new();
    let mut validated_allocations: Vec<(String, i64, i64)> = Vec::new();
    let mut allocation_sum: i64 = 0;
    for allocation in &input.allocations {
        let category_id = allocation.category_id.trim().to_string();
        ensure_category_exists(conn, &category_id)?;
        if seen_categories.contains(&category_id) {
            return Err("Each category can appear only once per budget.".to_string());
        }
        seen_categories.push(category_id.clone());
        if allocation.limit_minor < 0 {
            return Err("Envelope limit cannot be negative.".to_string());
        }
        let threshold = allocation.alert_threshold_pct.unwrap_or(80);
        if !(1..=100).contains(&threshold) {
            return Err("Alert threshold must be between 1 and 100 percent.".to_string());
        }
        allocation_sum = allocation_sum
            .checked_add(allocation.limit_minor)
            .ok_or_else(|| "Envelope total is too large.".to_string())?;
        validated_allocations.push((category_id, allocation.limit_minor, threshold));
    }
    if let Some(total_limit) = input.total_limit_minor {
        if allocation_sum > total_limit {
            return Err("Envelope limits exceed the budget total limit.".to_string());
        }
    }

    let budget_id = generate_uuid_v7()?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut budget = RowValues::new();
    budget.insert("id".to_string(), text_value(&budget_id));
    budget.insert("name".to_string(), text_value(&name));
    budget.insert("period_type".to_string(), text_value(period_type));
    budget.insert("start_day".to_string(), int_value(start_day));
    budget.insert("currency_code".to_string(), text_value(&currency_code));
    budget.insert(
        "rollover_enabled".to_string(),
        int_value(if input.rollover_enabled.unwrap_or(false) {
            1
        } else {
            0
        }),
    );
    budget.insert(
        "total_limit_minor".to_string(),
        match input.total_limit_minor {
            Some(limit) => int_value(limit),
            None => SqlValue::Null,
        },
    );
    insert_local_row_raw(&tx, device_id, "budgets", &budget)?;

    for (category_id, limit_minor, threshold) in validated_allocations {
        let allocation_id = generate_uuid_v7()?;
        let mut allocation = RowValues::new();
        allocation.insert("id".to_string(), text_value(&allocation_id));
        allocation.insert("budget_id".to_string(), text_value(&budget_id));
        allocation.insert("category_id".to_string(), text_value(category_id));
        allocation.insert("limit_minor".to_string(), int_value(limit_minor));
        allocation.insert(
            "alert_threshold_pct".to_string(),
            int_value(threshold),
        );
        insert_local_row_raw(&tx, device_id, "budget_allocations", &allocation)?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(budget_id)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftDeleteResult {
    pub id: String,
    pub hlc: String,
    pub deleted_rows: usize,
}

pub fn delete_budget(
    conn: &Connection,
    device_id: &str,
    id: &str,
) -> Result<SoftDeleteResult, String> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM budgets WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read budget: {error}"))?;
    if exists.is_none() {
        return Err("Budget not found or already deleted.".to_string());
    }
    let deleted_at = now_ms();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let allocation_ids: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT id FROM budget_allocations WHERE budget_id = ?1 AND deleted_at IS NULL",
            )
            .map_err(|error| format!("failed to read budget envelopes: {error}"))?;
        let rows = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("failed to read budget envelopes: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to read budget envelopes: {error}"))?;
        rows
    };
    let mut changes = RowValues::new();
    changes.insert("deleted_at".to_string(), int_value(deleted_at));
    let mut deleted_rows = 0usize;
    for allocation_id in &allocation_ids {
        update_local_row_raw(&tx, device_id, "budget_allocations", allocation_id, &changes)?;
        deleted_rows += 1;
    }
    let outcome = update_local_row_raw(&tx, device_id, "budgets", id, &changes)?;
    let latest_hlc = outcome.hlc;
    deleted_rows += 1;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(SoftDeleteResult {
        id: id.to_string(),
        hlc: latest_hlc,
        deleted_rows,
    })
}

// ---------------------------------------------------------------------------
// Recurring bills
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringBillView {
    pub id: String,
    pub name: String,
    pub account_id: Option<String>,
    pub account_name: Option<String>,
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub merchant: Option<String>,
    pub amount_minor: i64,
    pub currency_code: String,
    pub cadence_unit: String,
    pub cadence_interval: i64,
    pub anchor_date_ymd: String,
    pub next_due_ymd: String,
    pub remind_days_before: i64,
    pub remind_time_hhmm: String,
    pub is_auto_pay: i64,
    pub is_paused: i64,
    pub notes: Option<String>,
}

pub fn list_recurring_bills(conn: &Connection) -> Result<Vec<RecurringBillView>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT rb.id, rb.name, rb.account_id, a.name, rb.category_id, c.name, rb.merchant, \
                    rb.amount_minor, rb.currency_code, rb.cadence_unit, rb.cadence_interval, \
                    rb.anchor_date_ymd, rb.next_due_ymd, rb.remind_days_before, rb.remind_time_hhmm, \
                    rb.is_auto_pay, rb.is_paused, rb.notes \
             FROM recurring_bills rb \
             LEFT JOIN accounts a ON a.id = rb.account_id \
             LEFT JOIN categories c ON c.id = rb.category_id \
             WHERE rb.deleted_at IS NULL \
             ORDER BY rb.next_due_ymd ASC, rb.name COLLATE NOCASE ASC",
        )
        .map_err(|error| format!("failed to prepare bills query: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(RecurringBillView {
                id: row.get(0)?,
                name: row.get(1)?,
                account_id: row.get(2)?,
                account_name: row.get(3)?,
                category_id: row.get(4)?,
                category_name: row.get(5)?,
                merchant: row.get(6)?,
                amount_minor: row.get(7)?,
                currency_code: row.get(8)?,
                cadence_unit: row.get(9)?,
                cadence_interval: row.get(10)?,
                anchor_date_ymd: row.get(11)?,
                next_due_ymd: row.get(12)?,
                remind_days_before: row.get(13)?,
                remind_time_hhmm: row.get(14)?,
                is_auto_pay: row.get(15)?,
                is_paused: row.get(16)?,
                notes: row.get(17)?,
            })
        })
        .map_err(|error| format!("failed to query bills: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read bills: {error}"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRecurringBillInput {
    pub name: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub category_id: Option<String>,
    #[serde(default)]
    pub merchant: Option<String>,
    pub amount_minor: i64,
    pub currency_code: String,
    pub cadence_unit: String,
    #[serde(default)]
    pub cadence_interval: Option<i64>,
    pub anchor_date_ymd: String,
    pub next_due_ymd: String,
    #[serde(default)]
    pub remind_days_before: Option<i64>,
    #[serde(default)]
    pub remind_time_hhmm: Option<String>,
    #[serde(default)]
    pub is_auto_pay: Option<bool>,
    #[serde(default)]
    pub is_paused: Option<bool>,
    #[serde(default)]
    pub notes: Option<String>,
}

const CADENCE_UNITS: [&str; 4] = ["day", "week", "month", "year"];

pub fn create_recurring_bill(
    conn: &Connection,
    device_id: &str,
    input: CreateRecurringBillInput,
) -> Result<String, String> {
    let name = required_text(&input.name, 120, "Bill name")?;
    if input.amount_minor < 0 {
        return Err("Bill amount cannot be negative.".to_string());
    }
    let currency_code = clean_currency(&input.currency_code)?;
    let cadence_unit = input.cadence_unit.trim();
    if !CADENCE_UNITS.contains(&cadence_unit) {
        return Err("Choose a valid repeat frequency.".to_string());
    }
    let cadence_interval = input.cadence_interval.unwrap_or(1);
    if !(1..=365).contains(&cadence_interval) {
        return Err("Repeat interval must be between 1 and 365.".to_string());
    }
    let anchor_date_ymd = clean_ymd(&input.anchor_date_ymd, "Start date")?;
    let next_due_ymd = clean_ymd(&input.next_due_ymd, "Next due date")?;
    let remind_days_before = input.remind_days_before.unwrap_or(3);
    if !(0..=365).contains(&remind_days_before) {
        return Err("Reminder days must be between 0 and 365.".to_string());
    }
    let remind_time_hhmm = clean_hhmm(input.remind_time_hhmm.as_deref().unwrap_or("09:00"))?;
    let account_id = optional_text(input.account_id, 64, "Account")?;
    if let Some(account) = account_id.as_deref() {
        ensure_account_exists(conn, account)?;
    }
    let category_id = optional_text(input.category_id, 64, "Category")?;
    if let Some(category) = category_id.as_deref() {
        ensure_category_exists(conn, category)?;
    }
    let merchant = optional_text(input.merchant, 120, "Merchant")?;
    let notes = optional_text(input.notes, 4000, "Notes")?;

    let bill_id = generate_uuid_v7()?;
    let mut row = RowValues::new();
    row.insert("id".to_string(), text_value(&bill_id));
    row.insert("name".to_string(), text_value(&name));
    row.insert("account_id".to_string(), optional_text_value(account_id));
    row.insert("category_id".to_string(), optional_text_value(category_id));
    row.insert("merchant".to_string(), optional_text_value(merchant));
    row.insert("amount_minor".to_string(), int_value(input.amount_minor));
    row.insert("currency_code".to_string(), text_value(&currency_code));
    row.insert("cadence_unit".to_string(), text_value(cadence_unit));
    row.insert(
        "cadence_interval".to_string(),
        int_value(cadence_interval),
    );
    row.insert("anchor_date_ymd".to_string(), text_value(&anchor_date_ymd));
    row.insert("next_due_ymd".to_string(), text_value(&next_due_ymd));
    row.insert(
        "remind_days_before".to_string(),
        int_value(remind_days_before),
    );
    row.insert(
        "remind_time_hhmm".to_string(),
        text_value(&remind_time_hhmm),
    );
    row.insert(
        "is_auto_pay".to_string(),
        int_value(if input.is_auto_pay.unwrap_or(false) {
            1
        } else {
            0
        }),
    );
    row.insert(
        "is_paused".to_string(),
        int_value(if input.is_paused.unwrap_or(false) {
            1
        } else {
            0
        }),
    );
    row.insert("notes".to_string(), optional_text_value(notes));
    insert_local_row(conn, device_id, "recurring_bills", &row)?;
    Ok(bill_id)
}

// ---------------------------------------------------------------------------
// Account editing and removal
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountInput {
    pub institution_name: String,
    pub institution_kind: String,
    pub account_name: String,
    pub account_type: String,
    pub currency_code: String,
    pub opening_balance_minor: i64,
    #[serde(default)]
    pub include_in_net_worth: Option<bool>,
}

struct ExistingAccount {
    institution_id: String,
    account_name: String,
    account_type: String,
    currency_code: String,
    opening_balance_minor: i64,
    include_in_net_worth: i64,
    account_updated_hlc: String,
    institution_name: String,
    institution_kind: String,
}

pub fn update_account(
    conn: &Connection,
    device_id: &str,
    id: &str,
    input: UpdateAccountInput,
) -> Result<UpdateResult, String> {
    let existing = conn
        .query_row(
            "SELECT a.institution_id, a.name, a.account_type, a.currency_code, \
                    a.opening_balance_minor, a.include_in_net_worth, a.updated_hlc, \
                    i.name, i.kind \
             FROM accounts a JOIN institutions i ON i.id = a.institution_id \
             WHERE a.id = ?1 AND a.deleted_at IS NULL AND i.deleted_at IS NULL",
            params![id],
            |row| {
                Ok(ExistingAccount {
                    institution_id: row.get(0)?,
                    account_name: row.get(1)?,
                    account_type: row.get(2)?,
                    currency_code: row.get(3)?,
                    opening_balance_minor: row.get(4)?,
                    include_in_net_worth: row.get(5)?,
                    account_updated_hlc: row.get(6)?,
                    institution_name: row.get(7)?,
                    institution_kind: row.get(8)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("failed to read account: {error}"))?
        .ok_or_else(|| "Account not found.".to_string())?;

    let institution_name = required_text(&input.institution_name, 120, "Institution name")?;
    let account_name = required_text(&input.account_name, 120, "Account name")?;
    let institution_kind = input.institution_kind.trim();
    if !INSTITUTION_KINDS.contains(&institution_kind) {
        return Err("Choose a valid institution kind.".to_string());
    }
    let account_type = input.account_type.trim();
    if !ACCOUNT_TYPES.contains(&account_type) {
        return Err("Choose a valid account type.".to_string());
    }
    let currency_code = clean_currency(&input.currency_code)?;
    let include_in_net_worth = if input.include_in_net_worth.unwrap_or(true) {
        1
    } else {
        0
    };

    let mut institution_changes = RowValues::new();
    if existing.institution_name != institution_name {
        institution_changes.insert("name".to_string(), text_value(&institution_name));
    }
    if existing.institution_kind != institution_kind {
        institution_changes.insert("kind".to_string(), text_value(institution_kind));
    }
    let mut account_changes = RowValues::new();
    if existing.account_name != account_name {
        account_changes.insert("name".to_string(), text_value(&account_name));
    }
    if existing.account_type != account_type {
        account_changes.insert("account_type".to_string(), text_value(account_type));
    }
    if existing.currency_code != currency_code {
        account_changes.insert("currency_code".to_string(), text_value(&currency_code));
    }
    if existing.opening_balance_minor != input.opening_balance_minor {
        account_changes.insert(
            "opening_balance_minor".to_string(),
            int_value(input.opening_balance_minor),
        );
    }
    if existing.include_in_net_worth != include_in_net_worth {
        account_changes.insert(
            "include_in_net_worth".to_string(),
            int_value(include_in_net_worth),
        );
    }
    if institution_changes.is_empty() && account_changes.is_empty() {
        return Ok(UpdateResult {
            id: id.to_string(),
            hlc: existing.account_updated_hlc,
            changed_columns: Vec::new(),
        });
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut latest_hlc = existing.account_updated_hlc;
    let mut changed_columns = Vec::new();
    if !institution_changes.is_empty() {
        let outcome = update_local_row_raw(
            &tx,
            device_id,
            "institutions",
            &existing.institution_id,
            &institution_changes,
        )?;
        latest_hlc = outcome.hlc;
        changed_columns.extend(
            outcome
                .changed_columns
                .into_iter()
                .map(|column| format!("institution.{column}")),
        );
    }
    if !account_changes.is_empty() {
        let outcome = update_local_row_raw(&tx, device_id, "accounts", id, &account_changes)?;
        latest_hlc = outcome.hlc;
        changed_columns.extend(outcome.changed_columns);
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(UpdateResult {
        id: id.to_string(),
        hlc: latest_hlc,
        changed_columns,
    })
}

pub fn delete_account(
    conn: &Connection,
    device_id: &str,
    id: &str,
) -> Result<UpdateResult, String> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM accounts WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read account: {error}"))?;
    if exists.is_none() {
        return Err("Account not found or already removed.".to_string());
    }
    let mut changes = RowValues::new();
    changes.insert("deleted_at".to_string(), int_value(now_ms()));
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let outcome = update_local_row_raw(&tx, device_id, "accounts", id, &changes)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(UpdateResult {
        id: id.to_string(),
        hlc: outcome.hlc,
        changed_columns: outcome.changed_columns,
    })
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTransferInput {
    pub from_account_id: String,
    pub to_account_id: String,
    pub amount_minor: i64,
    pub occurred_at: i64,
    #[serde(default)]
    pub notes: Option<String>,
}

fn account_name_for(conn: &Connection, account_id: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT name FROM accounts WHERE id = ?1 AND deleted_at IS NULL",
        params![account_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| format!("failed to read account: {error}"))?
    .ok_or_else(|| "Choose existing accounts for the transfer.".to_string())
}

pub fn create_transfer(
    conn: &Connection,
    device_id: &str,
    input: CreateTransferInput,
) -> Result<String, String> {
    let from_id = input.from_account_id.trim();
    let to_id = input.to_account_id.trim();
    if from_id.is_empty() || to_id.is_empty() {
        return Err("Choose both accounts for the transfer.".to_string());
    }
    if from_id == to_id {
        return Err("Choose two different accounts for the transfer.".to_string());
    }
    if input.amount_minor <= 0 {
        return Err("Transfer amount must be greater than zero.".to_string());
    }
    if input.amount_minor > 9_000_000_000_000_000 {
        return Err("Transfer amount is too large.".to_string());
    }
    if input.occurred_at < 0 {
        return Err("Transfer date is invalid.".to_string());
    }
    let notes = optional_text(input.notes, 4000, "Notes")?;
    let from_currency = ensure_account_exists(conn, from_id)?;
    let to_currency = ensure_account_exists(conn, to_id)?;
    if from_currency != to_currency {
        return Err("Choose two accounts with the same currency for a transfer.".to_string());
    }
    let from_name = account_name_for(conn, from_id)?;
    let to_name = account_name_for(conn, to_id)?;
    let group_id = generate_uuid_v7()?;
    let out_id = generate_uuid_v7()?;
    let in_id = generate_uuid_v7()?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;

    let mut out_row = RowValues::new();
    out_row.insert("id".to_string(), text_value(&out_id));
    out_row.insert("account_id".to_string(), text_value(from_id));
    out_row.insert("transfer_peer_account_id".to_string(), text_value(to_id));
    out_row.insert("transfer_group_id".to_string(), text_value(&group_id));
    out_row.insert("kind".to_string(), text_value("transfer_out"));
    out_row.insert("amount_minor".to_string(), int_value(input.amount_minor));
    out_row.insert("currency_code".to_string(), text_value(&from_currency));
    out_row.insert("occurred_at".to_string(), int_value(input.occurred_at));
    out_row.insert("title".to_string(), text_value(format!("Transfer to {to_name}")));
    out_row.insert("notes".to_string(), optional_text_value(notes.clone()));
    out_row.insert("status".to_string(), text_value("cleared"));
    insert_local_row_raw(&tx, device_id, "transactions", &out_row)?;

    let mut in_row = RowValues::new();
    in_row.insert("id".to_string(), text_value(&in_id));
    in_row.insert("account_id".to_string(), text_value(to_id));
    in_row.insert("transfer_peer_account_id".to_string(), text_value(from_id));
    in_row.insert("transfer_group_id".to_string(), text_value(&group_id));
    in_row.insert("kind".to_string(), text_value("transfer_in"));
    in_row.insert("amount_minor".to_string(), int_value(input.amount_minor));
    in_row.insert("currency_code".to_string(), text_value(&to_currency));
    in_row.insert("occurred_at".to_string(), int_value(input.occurred_at));
    in_row.insert("title".to_string(), text_value(format!("Transfer from {from_name}")));
    in_row.insert("notes".to_string(), optional_text_value(notes));
    in_row.insert("status".to_string(), text_value("cleared"));
    insert_local_row_raw(&tx, device_id, "transactions", &in_row)?;

    tx.commit().map_err(|error| error.to_string())?;
    Ok(group_id)
}

// ---------------------------------------------------------------------------
// Recurring bill actions
// ---------------------------------------------------------------------------

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

fn ymd_parts(ymd: &str) -> Result<(i32, u32, u32), String> {
    let cleaned = clean_ymd(ymd, "Date")?;
    let year: i32 = cleaned[0..4]
        .parse()
        .map_err(|_| "Date is not a valid calendar date.".to_string())?;
    let month: u32 = cleaned[5..7]
        .parse()
        .map_err(|_| "Date is not a valid calendar date.".to_string())?;
    let day: u32 = cleaned[8..10]
        .parse()
        .map_err(|_| "Date is not a valid calendar date.".to_string())?;
    if day == 0 || day > days_in_month(year, month) {
        return Err("Date is not a valid calendar date.".to_string());
    }
    Ok((year, month, day))
}

fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let year = year as i64 - if month <= 2 { 1 } else { 0 };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let shifted_month = if month > 2 {
        month as i64 - 3
    } else {
        month as i64 + 9
    };
    let doy = (153 * shifted_month + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (
        (if month <= 2 { year + 1 } else { year }) as i32,
        month,
        day,
    )
}

fn format_ymd(year: i32, month: u32, day: u32) -> String {
    format!("{year:04}-{month:02}-{day:02}")
}

pub(crate) fn add_cadence_ymd(ymd: &str, unit: &str, interval: i64) -> Result<String, String> {
    if interval < 1 || interval > 365 {
        return Err("Repeat interval must be between 1 and 365.".to_string());
    }
    let (year, month, day) = ymd_parts(ymd)?;
    match unit.trim() {
        "day" | "week" => {
            let delta = if unit.trim() == "week" {
                interval * 7
            } else {
                interval
            };
            let (next_year, next_month, next_day) =
                civil_from_days(days_from_civil(year, month, day) + delta);
            Ok(format_ymd(next_year, next_month, next_day))
        }
        "month" | "year" => {
            let added_months = if unit.trim() == "year" {
                interval * 12
            } else {
                interval
            };
            let total_months = year as i64 * 12 + (month as i64 - 1) + added_months;
            let next_year = total_months.div_euclid(12) as i32;
            let next_month = total_months.rem_euclid(12) as u32 + 1;
            let next_day = day.min(days_in_month(next_year, next_month));
            Ok(format_ymd(next_year, next_month, next_day))
        }
        _ => Err("Choose a valid repeat frequency.".to_string()),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkBillPaidResult {
    pub transaction_id: String,
    pub occurrence_id: String,
    pub next_due_ymd: String,
}

struct BillForPayment {
    name: String,
    account_id: Option<String>,
    category_id: Option<String>,
    merchant: Option<String>,
    amount_minor: i64,
    cadence_unit: String,
    cadence_interval: i64,
    next_due_ymd: String,
    is_paused: i64,
    notes: Option<String>,
}

pub fn mark_bill_paid(
    conn: &Connection,
    device_id: &str,
    bill_id: &str,
    paid_at: i64,
    occurred_at: i64,
) -> Result<MarkBillPaidResult, String> {
    if occurred_at < 0 {
        return Err("Payment date is invalid.".to_string());
    }
    let bill = conn
        .query_row(
            "SELECT name, account_id, category_id, merchant, amount_minor, cadence_unit, \
                    cadence_interval, next_due_ymd, is_paused, notes \
             FROM recurring_bills WHERE id = ?1 AND deleted_at IS NULL",
            params![bill_id],
            |row| {
                Ok(BillForPayment {
                    name: row.get(0)?,
                    account_id: row.get(1)?,
                    category_id: row.get(2)?,
                    merchant: row.get(3)?,
                    amount_minor: row.get(4)?,
                    cadence_unit: row.get(5)?,
                    cadence_interval: row.get(6)?,
                    next_due_ymd: row.get(7)?,
                    is_paused: row.get(8)?,
                    notes: row.get(9)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("failed to read bill: {error}"))?
        .ok_or_else(|| "Recurring bill not found.".to_string())?;
    if bill.is_paused == 1 {
        return Err("Resume this bill before marking it paid.".to_string());
    }
    let account_id = bill
        .account_id
        .as_deref()
        .ok_or_else(|| "Choose an account for this bill before marking it paid.".to_string())?;
    let currency_code = ensure_account_exists(conn, account_id)
        .map_err(|_| "The bill account is missing or deleted.".to_string())?;
    let category_id = bill
        .category_id
        .as_deref()
        .ok_or_else(|| "Choose a category for this bill before marking it paid.".to_string())?;
    ensure_category_exists(conn, category_id)?;

    let due_ymd = bill.next_due_ymd.clone();
    let existing_occurrence: Option<(String, String)> = conn
        .query_row(
            "SELECT id, state FROM bill_occurrences \
             WHERE recurring_bill_id = ?1 AND due_ymd = ?2 AND deleted_at IS NULL",
            params![bill_id, due_ymd],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("failed to read bill occurrence: {error}"))?;
    if let Some((_, state)) = existing_occurrence.as_ref() {
        if state == "paid" {
            return Err("This bill occurrence is already paid.".to_string());
        }
        if state == "skipped" {
            return Err("This bill occurrence was skipped.".to_string());
        }
    }

    let next_due_ymd = add_cadence_ymd(
        &due_ymd,
        &bill.cadence_unit,
        bill.cadence_interval,
    )?;
    let transaction_id = generate_uuid_v7()?;
    let had_existing_occurrence = existing_occurrence.is_some();
    let occurrence_id = match existing_occurrence.as_ref() {
        Some((id, _)) => id.clone(),
        None => generate_uuid_v7()?,
    };

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;

    if !had_existing_occurrence {
        let mut occurrence = RowValues::new();
        occurrence.insert("id".to_string(), text_value(&occurrence_id));
        occurrence.insert("recurring_bill_id".to_string(), text_value(bill_id));
        occurrence.insert("due_ymd".to_string(), text_value(&due_ymd));
        occurrence.insert(
            "expected_amount_minor".to_string(),
            int_value(bill.amount_minor),
        );
        occurrence.insert("state".to_string(), text_value("upcoming"));
        insert_local_row_raw(&tx, device_id, "bill_occurrences", &occurrence)?;
    }

    let mut payment = RowValues::new();
    payment.insert("id".to_string(), text_value(&transaction_id));
    payment.insert("account_id".to_string(), text_value(account_id));
    payment.insert("category_id".to_string(), text_value(category_id));
    payment.insert("kind".to_string(), text_value("expense"));
    payment.insert("amount_minor".to_string(), int_value(bill.amount_minor));
    payment.insert("currency_code".to_string(), text_value(&currency_code));
    payment.insert("occurred_at".to_string(), int_value(occurred_at));
    payment.insert(
        "merchant".to_string(),
        optional_text_value(bill.merchant.clone()),
    );
    payment.insert("title".to_string(), text_value(&bill.name));
    payment.insert(
        "notes".to_string(),
        optional_text_value(bill.notes.clone()),
    );
    payment.insert("status".to_string(), text_value("cleared"));
    payment.insert("recurring_bill_id".to_string(), text_value(bill_id));
    insert_local_row_raw(&tx, device_id, "transactions", &payment)?;

    let mut paid_changes = RowValues::new();
    paid_changes.insert("state".to_string(), text_value("paid"));
    paid_changes.insert(
        "paid_transaction_id".to_string(),
        text_value(&transaction_id),
    );
    paid_changes.insert("paid_at".to_string(), int_value(paid_at));
    update_local_row_raw(&tx, device_id, "bill_occurrences", &occurrence_id, &paid_changes)?;

    let mut bill_changes = RowValues::new();
    bill_changes.insert("next_due_ymd".to_string(), text_value(&next_due_ymd));
    update_local_row_raw(&tx, device_id, "recurring_bills", bill_id, &bill_changes)?;

    tx.commit().map_err(|error| error.to_string())?;
    Ok(MarkBillPaidResult {
        transaction_id,
        occurrence_id,
        next_due_ymd,
    })
}

pub fn set_recurring_bill_paused(
    conn: &Connection,
    device_id: &str,
    id: &str,
    paused: bool,
) -> Result<UpdateResult, String> {
    let existing: Option<(i64, String)> = conn
        .query_row(
            "SELECT is_paused, updated_hlc FROM recurring_bills WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("failed to read bill: {error}"))?;
    let (is_paused, updated_hlc) =
        existing.ok_or_else(|| "Recurring bill not found.".to_string())?;
    let next = if paused { 1 } else { 0 };
    if is_paused == next {
        return Ok(UpdateResult {
            id: id.to_string(),
            hlc: updated_hlc,
            changed_columns: Vec::new(),
        });
    }
    let mut changes = RowValues::new();
    changes.insert("is_paused".to_string(), int_value(next));
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let outcome = update_local_row_raw(&tx, device_id, "recurring_bills", id, &changes)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(UpdateResult {
        id: id.to_string(),
        hlc: outcome.hlc,
        changed_columns: outcome.changed_columns,
    })
}

pub fn delete_recurring_bill(
    conn: &Connection,
    device_id: &str,
    id: &str,
) -> Result<SoftDeleteResult, String> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM recurring_bills WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read bill: {error}"))?;
    if exists.is_none() {
        return Err("Recurring bill not found or already deleted.".to_string());
    }
    let deleted_at = now_ms();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let occurrence_ids: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT id FROM bill_occurrences WHERE recurring_bill_id = ?1 AND deleted_at IS NULL",
            )
            .map_err(|error| format!("failed to read bill occurrences: {error}"))?;
        let rows = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("failed to read bill occurrences: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to read bill occurrences: {error}"))?;
        rows
    };
    let mut changes = RowValues::new();
    changes.insert("deleted_at".to_string(), int_value(deleted_at));
    let mut deleted_rows = 0usize;
    for occurrence_id in &occurrence_ids {
        update_local_row_raw(&tx, device_id, "bill_occurrences", occurrence_id, &changes)?;
        deleted_rows += 1;
    }
    let outcome = update_local_row_raw(&tx, device_id, "recurring_bills", id, &changes)?;
    deleted_rows += 1;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(SoftDeleteResult {
        id: id.to_string(),
        hlc: outcome.hlc,
        deleted_rows,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BillPaymentTransactionView {
    pub id: String,
    pub recurring_bill_id: String,
    pub title: String,
    pub amount_minor: i64,
    pub currency_code: String,
    pub occurred_at: i64,
}

pub fn list_bill_payment_transactions(
    conn: &Connection,
) -> Result<Vec<BillPaymentTransactionView>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, recurring_bill_id, title, amount_minor, currency_code, occurred_at \
             FROM transactions \
             WHERE deleted_at IS NULL AND recurring_bill_id IS NOT NULL \
             ORDER BY occurred_at ASC, id ASC",
        )
        .map_err(|error| format!("failed to prepare bill payments query: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(BillPaymentTransactionView {
                id: row.get(0)?,
                recurring_bill_id: row.get(1)?,
                title: row.get(2)?,
                amount_minor: row.get(3)?,
                currency_code: row.get(4)?,
                occurred_at: row.get(5)?,
            })
        })
        .map_err(|error| format!("failed to query bill payments: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read bill payments: {error}"))
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategorySpendRow {
    pub category_id: Option<String>,
    pub category_name: String,
    pub category_color: String,
    pub currency_code: String,
    pub total_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewPayload {
    pub accounts: Vec<AccountView>,
    pub recent_transactions: Vec<TransactionView>,
    pub category_spend: Vec<CategorySpendRow>,
    pub month_income_by_currency: Vec<CurrencyAmount>,
}

pub fn overview(conn: &Connection) -> Result<OverviewPayload, String> {
    let accounts = list_accounts(conn)?;
    let recent = list_transactions(
        conn,
        TransactionFilter {
            limit: Some(6),
            ..Default::default()
        },
    )?
    .rows;

    let start_ms: i64 = conn
        .query_row(
            "SELECT CAST(strftime('%s', 'now', 'start of month') AS INTEGER) * 1000",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("failed to compute month start: {error}"))?;
    let end_ms: i64 = conn
        .query_row(
            "SELECT CAST(strftime('%s', 'now', 'start of month', '+1 month') AS INTEGER) * 1000",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("failed to compute month end: {error}"))?;

    let mut stmt = conn
        .prepare(
            "SELECT t.category_id, COALESCE(c.name, 'Uncategorized'), COALESCE(c.color_hex, '#5B6B63'), \
                    t.currency_code, SUM(t.amount_minor) AS total_minor \
             FROM transactions t LEFT JOIN categories c ON c.id = t.category_id \
             WHERE t.deleted_at IS NULL AND t.kind = 'expense' \
               AND t.occurred_at >= ?1 AND t.occurred_at < ?2 \
             GROUP BY t.category_id, t.currency_code \
             ORDER BY total_minor DESC",
        )
        .map_err(|error| format!("failed to prepare month spend query: {error}"))?;
    let category_spend = stmt
        .query_map(params![start_ms, end_ms], |row| {
            Ok(CategorySpendRow {
                category_id: row.get(0)?,
                category_name: row.get(1)?,
                category_color: row.get(2)?,
                currency_code: row.get(3)?,
                total_minor: row.get(4)?,
            })
        })
        .map_err(|error| format!("failed to query month spend: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read month spend: {error}"))?;

    let mut income_stmt = conn
        .prepare(
            "SELECT currency_code, SUM(amount_minor) FROM transactions \
             WHERE deleted_at IS NULL AND kind = 'income' \
               AND occurred_at >= ?1 AND occurred_at < ?2 \
             GROUP BY currency_code ORDER BY currency_code ASC",
        )
        .map_err(|error| format!("failed to prepare month income query: {error}"))?;
    let month_income_by_currency = income_stmt
        .query_map(params![start_ms, end_ms], |row| {
            Ok(CurrencyAmount {
                currency_code: row.get(0)?,
                amount_minor: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
            })
        })
        .map_err(|error| format!("failed to query month income: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read month income: {error}"))?;

    Ok(OverviewPayload {
        accounts,
        recent_transactions: recent,
        category_spend,
        month_income_by_currency,
    })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use rusqlite::params;
    use std::collections::BTreeMap;

    fn setup_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("open memory db");
        conn.execute_batch("PRAGMA foreign_keys = ON;").expect("pragmas");
        conn.execute_batch(db::MIGRATION_V1_SQL).expect("schema v1");
        conn.execute_batch(db::MIGRATION_V2_SQL).expect("schema v2");
        conn.execute_batch(db::MIGRATION_V3_SQL).expect("schema v3");
        conn
    }

    fn insert_category(conn: &Connection, device: &str, name: &str, direction: &str) -> String {
        let id = generate_uuid_v7().expect("uuid");
        let mut row = BTreeMap::new();
        row.insert("id".to_string(), text_value(&id));
        row.insert("name".to_string(), text_value(name));
        row.insert("direction".to_string(), text_value(direction));
        row.insert("icon_name".to_string(), text_value("tag"));
        row.insert("color_hex".to_string(), text_value("#0E6B4E"));
        row.insert("sort_order".to_string(), int_value(0));
        insert_local_row(conn, device, "categories", &row).expect("insert category");
        id
    }

    #[test]
    fn creates_quarterly_and_annual_budgets_and_migration_keeps_allocations() {
        let conn = setup_conn();
        let device = "desktop-test";
        let category_id = insert_category(&conn, device, "Groceries", "expense");

        for period_type in ["quarterly", "annual"] {
            let budget_id = create_budget(
                &conn,
                device,
                CreateBudgetInput {
                    name: format!("{period_type} plan"),
                    period_type: period_type.to_string(),
                    start_day: Some(1),
                    currency_code: "PHP".to_string(),
                    rollover_enabled: Some(true),
                    total_limit_minor: Some(500_000),
                    allocations: vec![BudgetAllocationInput {
                        category_id: category_id.clone(),
                        limit_minor: 250_000,
                        alert_threshold_pct: Some(80),
                    }],
                },
            )
            .expect("create multi-period budget");
            let stored_period: String = conn
                .query_row(
                    "SELECT period_type FROM budgets WHERE id = ?1",
                    params![budget_id],
                    |row| row.get(0),
                )
                .expect("budget row");
            assert_eq!(stored_period, period_type);
            let allocation_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM budget_allocations WHERE budget_id = ?1",
                    params![budget_id],
                    |row| row.get(0),
                )
                .expect("allocations");
            assert_eq!(allocation_count, 1);
        }

        let migration_conn = Connection::open_in_memory().expect("open migration db");
        migration_conn
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("fk");
        migration_conn
            .execute_batch(db::MIGRATION_V1_SQL)
            .expect("v1");
        migration_conn
            .execute_batch(db::MIGRATION_V2_SQL)
            .expect("v2");
        migration_conn
            .execute_batch(
                "INSERT INTO budgets (id, name, period_type, currency_code, updated_hlc) VALUES ('bud-legacy', 'Legacy', 'monthly', 'PHP', 'h');\
                 INSERT INTO categories (id, name, direction, icon_name, color_hex, updated_hlc) VALUES ('cat-legacy', 'Food', 'expense', 'tag', '#000000', 'h');\
                 INSERT INTO budget_allocations (id, budget_id, category_id, limit_minor, updated_hlc) VALUES ('alloc-legacy', 'bud-legacy', 'cat-legacy', 500, 'h');",
            )
            .expect("legacy data");
        migration_conn
            .execute_batch("PRAGMA foreign_keys = OFF;")
            .expect("fk off");
        let migration_tx = migration_conn
            .unchecked_transaction()
            .expect("migration tx");
        migration_tx
            .execute_batch(db::MIGRATION_V3_SQL)
            .expect("migration v3");
        migration_tx.commit().expect("commit migration v3");
        migration_conn
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("fk on");
        let fk_issues: i64 = migration_conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| row.get(0))
            .expect("fk check");
        assert_eq!(fk_issues, 0);
        let kept: i64 = migration_conn
            .query_row(
                "SELECT COUNT(*) FROM budget_allocations WHERE budget_id = 'bud-legacy'",
                [],
                |row| row.get(0),
            )
            .expect("kept allocation");
        assert_eq!(kept, 1);
    }

    #[test]
    fn editing_amount_and_category_emits_only_changed_columns() {
        let conn = setup_conn();
        let device = "desktop-test";
        let account_id = create_account(
            &conn,
            device,
            CreateAccountInput {
                institution_name: "BPI".to_string(),
                institution_kind: "bank".to_string(),
                account_name: "Checking".to_string(),
                account_type: "checking".to_string(),
                currency_code: "PHP".to_string(),
                opening_balance_minor: 100_000,
                include_in_net_worth: Some(true),
            },
        )
        .expect("create account");
        let food_id = insert_category(&conn, device, "Food", "expense");
        let transport_id = insert_category(&conn, device, "Transport", "expense");

        let tx_id = create_transaction(
            &conn,
            device,
            TransactionInput {
                account_id: account_id.clone(),
                category_id: Some(food_id.clone()),
                kind: "expense".to_string(),
                amount_minor: 4250,
                occurred_at: 1_700_000_000_000,
                title: "Lunch".to_string(),
                merchant: Some("Cafe".to_string()),
                notes: None,
                tags: Some(" lunch , work , lunch ".to_string()),
                status: None,
                items: Some(vec![
                    SplitItemInput {
                        name: "Rice bowl".to_string(),
                        amount_minor: 3000,
                        category_id: None,
                    },
                    SplitItemInput {
                        name: "Iced tea".to_string(),
                        amount_minor: 1250,
                        category_id: None,
                    },
                ]),
            },
        )
        .expect("create transaction");

        let stored_tags: String = conn
            .query_row(
                "SELECT tags FROM transactions WHERE id = ?1",
                params![tx_id],
                |row| row.get(0),
            )
            .expect("tags stored");
        assert_eq!(stored_tags, "lunch,work");

        let items = get_transaction_detail(&conn, &tx_id)
            .expect("detail")
            .items;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].amount_minor, 3000);

        let before_account_deltas: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hlc_changes WHERE origin_device_id = ?1",
                params![device],
                |row| row.get(0),
            )
            .expect("count before");
        let before_max: String = conn
            .query_row("SELECT MAX(hlc) FROM hlc_changes", [], |row| row.get(0))
            .expect("max before");

        let outcome = update_transaction(
            &conn,
            device,
            &tx_id,
            UpdateTransactionInput {
                account_id: None,
                category_id: Some(transport_id.clone()),
                kind: None,
                amount_minor: Some(5125),
                occurred_at: None,
                title: None,
                merchant: None,
                notes: None,
                tags: None,
                status: None,
            },
        )
        .expect("update transaction");
        let mut changed = outcome.changed_columns.clone();
        changed.sort();
        assert_eq!(changed, vec!["amount_minor", "category_id"]);

        let delta_columns: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT column_name FROM hlc_changes WHERE hlc = ?1 ORDER BY column_name ASC",
                )
                .unwrap();
            let rows = stmt
                .query_map(params![outcome.hlc], |row| row.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            rows
        };
        assert_eq!(delta_columns, vec!["amount_minor", "category_id"]);

        let after_account_deltas: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hlc_changes WHERE origin_device_id = ?1",
                params![device],
                |row| row.get(0),
            )
            .expect("count after");
        // Exactly two field-level delta rows were appended.
        assert_eq!(after_account_deltas, before_account_deltas + 2);

        let after_max: String = conn
            .query_row("SELECT MAX(hlc) FROM hlc_changes", [], |row| row.get(0))
            .expect("max after");
        assert!(after_max.as_str() > before_max.as_str());

        let (amount, category): (i64, String) = conn
            .query_row(
                "SELECT amount_minor, category_id FROM transactions WHERE id = ?1",
                params![tx_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read transaction");
        assert_eq!(amount, 5125);
        assert_eq!(category, transport_id);

        // Saving unchanged fields appends nothing.
        let noop = update_transaction(
            &conn,
            device,
            &tx_id,
            UpdateTransactionInput {
                amount_minor: Some(5125),
                category_id: Some(transport_id.clone()),
                ..Default::default()
            },
        )
        .expect("noop update");
        assert!(noop.changed_columns.is_empty());
        let after_noop: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hlc_changes WHERE origin_device_id = ?1",
                params![device],
                |row| row.get(0),
            )
            .expect("count after noop");
        assert_eq!(after_noop, after_account_deltas);
    }

    #[test]
    fn soft_deleting_transaction_keeps_row_and_appends_tombstone_delta() {
        let conn = setup_conn();
        let device = "desktop-test";
        let account_id = create_account(
            &conn,
            device,
            CreateAccountInput {
                institution_name: "GCash".to_string(),
                institution_kind: "ewallet".to_string(),
                account_name: "Wallet".to_string(),
                account_type: "ewallet".to_string(),
                currency_code: "PHP".to_string(),
                opening_balance_minor: 50_000,
                include_in_net_worth: Some(true),
            },
        )
        .expect("create account");
        let category_id = insert_category(&conn, device, "Food", "expense");
        let tx_id = create_transaction(
            &conn,
            device,
            TransactionInput {
                account_id,
                category_id: Some(category_id),
                kind: "expense".to_string(),
                amount_minor: 1299,
                occurred_at: 1_700_000_000_000,
                title: "Snack".to_string(),
                merchant: None,
                notes: None,
                tags: None,
                status: None,
                items: None,
            },
        )
        .expect("create");
        let outcome = delete_transaction(&conn, device, &tx_id).expect("delete");
        assert_eq!(outcome.changed_columns, vec!["deleted_at"]);
        let (row_count, deleted_at): (i64, Option<i64>) = conn
            .query_row(
                "SELECT 1, deleted_at FROM transactions WHERE id = ?1",
                params![tx_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("row still exists");
        assert_eq!(row_count, 1);
        assert!(deleted_at.is_some());
        let delta: String = conn
            .query_row(
                "SELECT value_json FROM hlc_changes WHERE hlc = ?1 AND column_name = 'deleted_at'",
                params![outcome.hlc],
                |row| row.get(0),
            )
            .expect("tombstone delta");
        assert_eq!(delta, deleted_at.map(|v| v.to_string()).unwrap());
        let ledger = list_transactions(&conn, TransactionFilter::default()).expect("list");
        assert!(ledger.rows.is_empty());
    }

    #[test]
    fn cadence_dates_clamp_and_roll_across_year() {
        assert_eq!(add_cadence_ymd("2026-01-31", "month", 1).unwrap(), "2026-02-28");
        assert_eq!(add_cadence_ymd("2024-01-31", "month", 1).unwrap(), "2024-02-29");
        assert_eq!(add_cadence_ymd("2026-12-15", "month", 1).unwrap(), "2027-01-15");
        assert_eq!(add_cadence_ymd("2024-02-28", "day", 1).unwrap(), "2024-02-29");
        assert_eq!(add_cadence_ymd("2026-12-25", "week", 2).unwrap(), "2027-01-08");
        assert_eq!(add_cadence_ymd("2024-02-29", "year", 1).unwrap(), "2025-02-28");
    }

    fn create_test_account(conn: &Connection, device: &str, name: &str) -> String {
        create_account(
            conn,
            device,
            CreateAccountInput {
                institution_name: "BPI".to_string(),
                institution_kind: "bank".to_string(),
                account_name: name.to_string(),
                account_type: "checking".to_string(),
                currency_code: "PHP".to_string(),
                opening_balance_minor: 100_000,
                include_in_net_worth: Some(true),
            },
        )
        .expect("create account")
    }

    #[test]
    fn transferring_and_editing_accounts_updates_balances_and_soft_deletes() {
        let conn = setup_conn();
        let device = "desktop-test";
        let from_id = create_test_account(&conn, device, "Everyday");
        let to_id = create_test_account(&conn, device, "Savings");

        let outcome = update_account(
            &conn,
            device,
            &from_id,
            UpdateAccountInput {
                institution_name: "BPI".to_string(),
                institution_kind: "bank".to_string(),
                account_name: "Everyday checking".to_string(),
                account_type: "checking".to_string(),
                currency_code: "PHP".to_string(),
                opening_balance_minor: 100_000,
                include_in_net_worth: Some(true),
            },
        )
        .expect("update account");
        assert_eq!(outcome.changed_columns, vec!["name"]);

        let group_id = create_transfer(
            &conn,
            device,
            CreateTransferInput {
                from_account_id: from_id.clone(),
                to_account_id: to_id.clone(),
                amount_minor: 25_000,
                occurred_at: 1_700_000_000_000,
                notes: Some("Move to savings".to_string()),
            },
        )
        .expect("transfer");
        let legs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE transfer_group_id = ?1",
                params![group_id],
                |row| row.get(0),
            )
            .expect("legs");
        assert_eq!(legs, 2);
        let accounts = list_accounts(&conn).expect("accounts");
        let from_balance = accounts.iter().find(|a| a.id == from_id).unwrap().balance_minor;
        let to_balance = accounts.iter().find(|a| a.id == to_id).unwrap().balance_minor;
        assert_eq!(from_balance, 75_000);
        assert_eq!(to_balance, 125_000);

        let wrong_currency = create_account(
            &conn,
            device,
            CreateAccountInput {
                institution_name: "USD Bank".to_string(),
                institution_kind: "bank".to_string(),
                account_name: "USD".to_string(),
                account_type: "checking".to_string(),
                currency_code: "USD".to_string(),
                opening_balance_minor: 0,
                include_in_net_worth: Some(true),
            },
        )
        .expect("usd account");
        assert!(create_transfer(
            &conn,
            device,
            CreateTransferInput {
                from_account_id: from_id.clone(),
                to_account_id: wrong_currency,
                amount_minor: 100,
                occurred_at: 1_700_000_000_000,
                notes: None,
            },
        )
        .is_err());

        delete_account(&conn, device, &to_id).expect("delete account");
        let remaining = list_accounts(&conn).expect("accounts after delete");
        assert!(remaining.iter().all(|account| account.id != to_id));
        let kept_legs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE transfer_group_id = ?1 AND deleted_at IS NULL",
                params![group_id],
                |row| row.get(0),
            )
            .expect("legs remain");
        assert_eq!(kept_legs, 2);
    }

    #[test]
    fn marking_bill_paid_creates_expense_and_advances_next_due_date() {
        let conn = setup_conn();
        let device = "desktop-test";
        let account_id = create_test_account(&conn, device, "Wallet");
        let category_id = insert_category(&conn, device, "Utilities", "expense");
        let bill_id = create_recurring_bill(
            &conn,
            device,
            CreateRecurringBillInput {
                name: "Electricity".to_string(),
                account_id: Some(account_id.clone()),
                category_id: Some(category_id.clone()),
                merchant: None,
                amount_minor: 5_000,
                currency_code: "PHP".to_string(),
                cadence_unit: "month".to_string(),
                cadence_interval: Some(1),
                anchor_date_ymd: "2026-01-31".to_string(),
                next_due_ymd: "2026-01-31".to_string(),
                remind_days_before: None,
                remind_time_hhmm: None,
                is_auto_pay: None,
                is_paused: None,
                notes: None,
            },
        )
        .expect("create bill");

        let paid = mark_bill_paid(&conn, device, &bill_id, 1_700_000_000_000, 1_700_000_000_000)
            .expect("mark paid");
        assert_eq!(paid.next_due_ymd, "2026-02-28");
        let (kind, amount, linked_bill): (String, i64, Option<String>) = conn
            .query_row(
                "SELECT kind, amount_minor, recurring_bill_id FROM transactions WHERE id = ?1 AND deleted_at IS NULL",
                params![paid.transaction_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("payment transaction");
        assert_eq!(kind, "expense");
        assert_eq!(amount, 5_000);
        assert_eq!(linked_bill.as_deref(), Some(bill_id.as_str()));
        let state: String = conn
            .query_row(
                "SELECT state FROM bill_occurrences WHERE id = ?1 AND deleted_at IS NULL",
                params![paid.occurrence_id],
                |row| row.get(0),
            )
            .expect("occurrence");
        assert_eq!(state, "paid");
        let balance = list_accounts(&conn)
            .expect("accounts")
            .into_iter()
            .find(|account| account.id == account_id)
            .unwrap()
            .balance_minor;
        assert_eq!(balance, 95_000);

        set_recurring_bill_paused(&conn, device, &bill_id, true).expect("pause");
        assert!(mark_bill_paid(&conn, device, &bill_id, 1_700_000_000_000, 1_700_000_000_000).is_err());
        let payments = list_bill_payment_transactions(&conn).expect("payments");
        assert_eq!(payments.len(), 1);
        let deleted = delete_recurring_bill(&conn, device, &bill_id).expect("delete bill");
        assert_eq!(deleted.deleted_rows, 2);
        assert!(list_recurring_bills(&conn).expect("bills").is_empty());
    }
}
