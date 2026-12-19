use std::sync::Arc;

use rusqlite::Connection;
use serde::Serialize;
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

fn mask_secret(secret: &str) -> String {
    let characters: Vec<char> = secret.chars().collect();
    if characters.len() <= 8 {
        return "********".to_string();
    }
    let prefix: String = characters[..4].iter().collect();
    let suffix: String = characters[characters.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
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
    with_conn(state.inner(), |conn, device| {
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
    with_conn(state.inner(), |conn, device| {
        workbench::create_transaction(conn, device, input)
    })
}

#[tauri::command]
pub fn update_transaction(
    state: State<'_, Arc<AppState>>,
    id: String,
    input: workbench::UpdateTransactionInput,
) -> Result<workbench::UpdateResult, String> {
    with_conn(state.inner(), |conn, device| {
        workbench::update_transaction(conn, device, &id, input)
    })
}

#[tauri::command]
pub fn delete_transaction(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::UpdateResult, String> {
    with_conn(state.inner(), |conn, device| {
        workbench::delete_transaction(conn, device, &id)
    })
}

#[tauri::command]
pub fn bulk_assign_category(
    state: State<'_, Arc<AppState>>,
    transaction_ids: Vec<String>,
    category_id: String,
) -> Result<workbench::BulkCategoryResult, String> {
    with_conn(state.inner(), |conn, device| {
        workbench::bulk_assign_category(conn, device, transaction_ids, &category_id)
    })
}

#[tauri::command]
pub fn list_budgets(
    state: State<'_, Arc<AppState>>,
    period_start_ms: i64,
    period_end_ms: i64,
) -> Result<Vec<workbench::BudgetView>, String> {
    with_conn(state.inner(), |conn, _device| {
        workbench::list_budgets(conn, period_start_ms, period_end_ms)
    })
}

#[tauri::command]
pub fn create_budget(
    state: State<'_, Arc<AppState>>,
    input: workbench::CreateBudgetInput,
) -> Result<String, String> {
    with_conn(state.inner(), |conn, device| {
        workbench::create_budget(conn, device, input)
    })
}

#[tauri::command]
pub fn delete_budget(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<workbench::SoftDeleteResult, String> {
    with_conn(state.inner(), |conn, device| {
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
    with_conn(state.inner(), |conn, device| {
        workbench::create_recurring_bill(conn, device, input)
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
        format!("127.0.0.1:{}", sync_server::DEFAULT_SYNC_PORT)
    } else {
        listener.bind.clone()
    };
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
