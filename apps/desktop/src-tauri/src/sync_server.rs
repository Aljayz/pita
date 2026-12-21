use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::{Body, Bytes},
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as AxumPath, Query, State,
    },
    http::{header, HeaderMap, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, head, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use rusqlite::Connection;
use tauri::Emitter;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, oneshot};
use tower_http::limit::RequestBodyLimitLayer;

use crate::db;

pub const DEFAULT_SYNC_PORT: u16 = 47821;
pub const DEFAULT_PULL_LIMIT: u32 = 500;
pub const MAX_PULL_LIMIT: u32 = 1000;
pub const MAX_TIMESTAMP_DRIFT_SECS: u64 = 120;
pub const MAX_MEDIA_BYTES: usize = 16 * 1024 * 1024;

pub struct ListenerControl {
    pub bind: String,
    pub bound_addr: Option<String>,
    pub running: bool,
    pub status: String,
    pub error: Option<String>,
    pub shutdown: Option<oneshot::Sender<()>>,
    pub generation: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenerStatus {
    pub running: bool,
    pub bind: String,
    pub bound_addr: Option<String>,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PeerActivity {
    pub device_id: String,
    pub last_seen_at: u64,
    pub last_endpoint: String,
    pub request_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerActivityView {
    pub device_id: String,
    pub last_seen_at: u64,
    pub last_endpoint: String,
    pub request_count: u64,
}

pub struct AppState {
    pub device_id: String,
    pub app_version: String,
    pub schema_version: u32,
    pub db: Mutex<Option<Connection>>,
    pub sync_secret: RwLock<Option<String>>,
    pub media_dir: PathBuf,
    pub data_dir: PathBuf,
    pub listener: Mutex<ListenerControl>,
    pub peers: Mutex<BTreeMap<String, PeerActivity>>,
    pub app_handle: std::sync::OnceLock<tauri::AppHandle>,
    /// Real-time fan-out for authenticated phones waiting on desktop changes.
    pub changes_tx: broadcast::Sender<String>,
    /// Closes open event streams when the listener stops.
    pub shutdown_tx: broadcast::Sender<()>,
}

impl AppState {
    /// Tell connected phones that desktop may have newer changes to pull.
    pub fn notify_changes_available(&self) {
        let payload = serde_json::json!({
            "type": "changes_available",
            "at": SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0),
        })
        .to_string();
        let _ = self.changes_tx.send(payload);
    }
}

#[derive(Debug, Serialize)]
pub struct SyncHealthResponse {
    pub device_id: String,
    pub schema_version: u32,
    pub max_hlc: Option<String>,
    pub app_version: String,
}

#[derive(Debug, Deserialize)]
pub struct PullSyncRequest {
    pub since_hlc: Option<String>,
    #[serde(default = "default_pull_limit")]
    pub limit: u32,
}

#[derive(Debug, Deserialize)]
pub struct PullQuery {
    pub since: Option<String>,
    pub peer_id: Option<String>,
    pub limit: Option<u32>,
}

fn default_pull_limit() -> u32 {
    DEFAULT_PULL_LIMIT
}

#[derive(Debug, Serialize)]
pub struct PullSyncResponse {
    pub changes: Vec<db::HlcChangeRow>,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
pub struct IncomingChange {
    pub hlc: String,
    pub table_name: String,
    pub row_id: String,
    pub column_name: String,
    pub value_json: Option<String>,
    pub origin_device_id: String,
}

#[derive(Debug, Deserialize)]
pub struct PushSyncRequest {
    pub changes: Vec<IncomingChange>,
    pub origin_device_id: String,
}

#[derive(Debug, Serialize)]
pub struct PushSyncResponse {
    pub accepted_count: usize,
    pub server_max_hlc: Option<String>,
    pub current_hlc: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub error: String,
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (
        status,
        Json(ErrorBody {
            error: message.to_string(),
        }),
    )
        .into_response()
}

fn build_router(state: Arc<AppState>) -> Router {
    let protected = Router::new()
        .route("/v1/sync/pull", post(pull))
        .route("/v1/sync/push", post(push))
        .route("/api/v1/sync/pull", get(pull_get))
        .route("/api/v1/sync/push", post(push))
        .route("/v1/sync/events", get(sync_events))
        .route("/api/v1/sync/events", get(sync_events))
        .route(
            "/v1/media/{sha256}",
            head(head_media).get(get_media).put(put_media),
        )
        .route(
            "/api/v1/media/{sha256}",
            head(head_media).get(get_media).put(put_media),
        )
        .layer(middleware::from_fn_with_state(state.clone(), require_hmac))
        .layer(RequestBodyLimitLayer::new(MAX_MEDIA_BYTES));

    Router::new()
        .route("/v1/health", get(health))
        .merge(protected)
        .with_state(state)
}

fn status_from_control(control: &ListenerControl) -> ListenerStatus {
    ListenerStatus {
        running: control.running,
        bind: control.bind.clone(),
        bound_addr: control.bound_addr.clone(),
        status: control.status.clone(),
        error: control.error.clone(),
    }
}

pub fn listener_status(state: &AppState) -> Result<ListenerStatus, String> {
    let control = state
        .listener
        .lock()
        .map_err(|_| "listener lock poisoned".to_string())?;
    Ok(status_from_control(&control))
}

fn validate_bind(bind: &str) -> Result<(), String> {
    let Some((host, port)) = bind.rsplit_once(':') else {
        return Err("Bind address must look like host:port, e.g. 0.0.0.0:47821.".to_string());
    };
    if host.trim().is_empty() {
        return Err("Bind address needs a host, e.g. 127.0.0.1 or a Tailscale IP.".to_string());
    }
    let port: u16 = port
        .parse()
        .map_err(|_| "Bind address needs a numeric port between 1 and 65535.".to_string())?;
    if port == 0 {
        return Err("Bind port must be between 1 and 65535.".to_string());
    }
    Ok(())
}

/// Start the embedded Axum listener on the requested host:port. The listener
/// can be stopped and restarted without restarting the desktop app.
pub fn start_listener(state: &Arc<AppState>, bind: String) -> Result<ListenerStatus, String> {
    let bind = bind.trim().to_string();
    validate_bind(&bind)?;
    let has_secret = state
        .sync_secret
        .read()
        .map(|guard| guard.is_some())
        .unwrap_or(false);
    if !has_secret {
        return Err("Set a pairing secret before starting the sync listener.".to_string());
    }

    let mut control = state
        .listener
        .lock()
        .map_err(|_| "listener lock poisoned".to_string())?;
    if control.running {
        return Err("Sync listener is already running.".to_string());
    }
    control.generation = control.generation.wrapping_add(1);
    let generation = control.generation;
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    control.running = true;
    control.bind = bind.clone();
    control.bound_addr = None;
    control.status = "starting".to_string();
    control.error = None;
    control.shutdown = Some(shutdown_tx);
    let status = status_from_control(&control);
    drop(control);

    let state_clone = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        let result = run_listener(bind, Arc::clone(&state_clone), generation, shutdown_rx).await;
        if let Ok(mut control) = state_clone.listener.lock() {
            if control.generation != generation {
                return;
            }
            control.running = false;
            control.shutdown = None;
            control.bound_addr = None;
            if let Err(error) = result {
                control.status = "error".to_string();
                control.error = Some(error);
            } else if control.status != "error" {
                control.status = "stopped".to_string();
            }
        }
    });
    Ok(status)
}

pub fn stop_listener(state: &Arc<AppState>) -> Result<ListenerStatus, String> {
    let mut control = state
        .listener
        .lock()
        .map_err(|_| "listener lock poisoned".to_string())?;
    control.generation = control.generation.wrapping_add(1);
    if let Some(sender) = control.shutdown.take() {
        let _ = sender.send(());
    }
    let _ = state.shutdown_tx.send(());
    control.running = false;
    control.bound_addr = None;
    control.status = "stopped".to_string();
    control.error = None;
    Ok(status_from_control(&control))
}

async fn run_listener(
    bind: String,
    state: Arc<AppState>,
    generation: u64,
    mut shutdown: oneshot::Receiver<()>,
) -> Result<(), String> {
    let bind_result = tokio::select! {
        biased;
        _ = &mut shutdown => return Ok(()),
        result = tokio::net::TcpListener::bind(&bind) => result,
    };
    let listener = bind_result.map_err(|error| format!("failed to bind {bind}: {error}"))?;
    let local_addr = listener.local_addr().map(|addr| addr.to_string()).ok();
    if let Ok(mut control) = state.listener.lock() {
        if control.generation != generation {
            return Ok(());
        }
        control.bound_addr = local_addr;
        control.status = "running".to_string();
    }
    let app = build_router(state);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = shutdown.await;
        })
        .await
        .map_err(|error| format!("listener error: {error}"))
}

pub fn peer_views(state: &AppState) -> Vec<PeerActivityView> {
    let mut peers: Vec<PeerActivityView> = state
        .peers
        .lock()
        .map(|guard| {
            guard
                .values()
                .map(|peer| PeerActivityView {
                    device_id: peer.device_id.clone(),
                    last_seen_at: peer.last_seen_at,
                    last_endpoint: peer.last_endpoint.clone(),
                    request_count: peer.request_count,
                })
                .collect()
        })
        .unwrap_or_default();
    peers.sort_by(|left, right| right.last_seen_at.cmp(&left.last_seen_at));
    peers
}

async fn health(State(state): State<Arc<AppState>>) -> Json<SyncHealthResponse> {
    let max_hlc = state
        .db
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().and_then(|conn| db::max_hlc(conn).ok()))
        .flatten();
    Json(SyncHealthResponse {
        device_id: state.device_id.clone(),
        schema_version: state.schema_version,
        max_hlc,
        app_version: state.app_version.clone(),
    })
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

/// HMAC-SHA256 authentication for every route except /v1/health.
/// Headers: X-Device-Id, X-Timestamp (Unix seconds), X-Signature.
/// Signature = lowercase hex HMAC-SHA256(pairing_secret, "{device_id}\n{timestamp}").
async fn require_hmac(
    State(state): State<Arc<AppState>>,
    request: Request<Body>,
    next: Next,
) -> Result<Response, Response> {
    let Some(secret) = state
        .sync_secret
        .read()
        .ok()
        .and_then(|guard| guard.clone())
    else {
        return Err(error_response(
            StatusCode::UNAUTHORIZED,
            "pairing secret is not configured on this device",
        ));
    };

    let headers = request.headers();
    let (Some(device_id), Some(timestamp), Some(signature)) = (
        header_str(headers, "x-device-id"),
        header_str(headers, "x-timestamp"),
        header_str(headers, "x-signature"),
    ) else {
        return Err(error_response(
            StatusCode::UNAUTHORIZED,
            "missing X-Device-Id, X-Timestamp or X-Signature header",
        ));
    };
    let peer_device_id = device_id.to_string();

    let Ok(timestamp_secs) = timestamp.parse::<u64>() else {
        return Err(error_response(
            StatusCode::UNAUTHORIZED,
            "X-Timestamp must be Unix seconds",
        ));
    };
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    if now_secs.abs_diff(timestamp_secs) > MAX_TIMESTAMP_DRIFT_SECS {
        return Err(error_response(
            StatusCode::UNAUTHORIZED,
            "stale or future-skewed X-Timestamp",
        ));
    }

    let Ok(expected_signature) = hex::decode(signature) else {
        return Err(error_response(StatusCode::UNAUTHORIZED, "invalid X-Signature"));
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return Err(error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid pairing secret",
        ));
    };
    mac.update(format!("{device_id}\n{timestamp}").as_bytes());
    if mac.verify_slice(&expected_signature).is_err() {
        return Err(error_response(StatusCode::UNAUTHORIZED, "invalid signature"));
    }

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let endpoint = format!("{} {}", request.method(), request.uri().path());
    if let Ok(mut peers) = state.peers.lock() {
        let entry = peers
            .entry(peer_device_id.clone())
            .or_insert_with(|| PeerActivity {
                device_id: peer_device_id,
                last_seen_at: 0,
                last_endpoint: String::new(),
                request_count: 0,
            });
        entry.last_seen_at = now_ms;
        entry.last_endpoint = endpoint;
        entry.request_count += 1;
    }

    Ok(next.run(request).await)
}

async fn sync_events(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> Response {
    ws.on_upgrade(move |socket| handle_sync_events(socket, state))
}

async fn handle_sync_events(mut socket: WebSocket, state: Arc<AppState>) {
    let mut changes_rx = state.changes_tx.subscribe();
    let mut shutdown_rx = state.shutdown_tx.subscribe();
    let mut keepalive = tokio::time::interval(std::time::Duration::from_secs(25));
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    keepalive.tick().await;

    let ready = serde_json::json!({
        "type": "ready",
        "deviceId": state.device_id,
    })
    .to_string();
    if socket.send(Message::Text(ready.into())).await.is_err() {
        return;
    }

    loop {
        tokio::select! {
            biased;
            _ = shutdown_rx.recv() => {
                let _ = socket.send(Message::Close(None)).await;
                break;
            }
            event = changes_rx.recv() => match event {
                Ok(payload) => {
                    if socket.send(Message::Text(payload.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let fallback = serde_json::json!({"type": "changes_available"}).to_string();
                    if socket.send(Message::Text(fallback.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | None => break,
                Some(Ok(Message::Ping(payload))) => {
                    let _ = socket.send(Message::Pong(payload)).await;
                }
                Some(Ok(_)) => {}
                Some(Err(_)) => break,
            },
            _ = keepalive.tick() => {
                if socket.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
            }
        }
    }
}

fn pull_response(
    state: &Arc<AppState>,
    since_hlc: Option<&str>,
    limit: Option<u32>,
) -> Result<Json<PullSyncResponse>, Response> {
    let limit = limit.unwrap_or(DEFAULT_PULL_LIMIT).clamp(1, MAX_PULL_LIMIT);
    let guard = state
        .db
        .lock()
        .map_err(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "database lock poisoned"))?;
    let Some(conn) = guard.as_ref() else {
        return Err(error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "local database is locked (no SQLCipher key configured)",
        ));
    };
    let (changes, has_more) = db::pull_changes(conn, since_hlc, limit)
        .map_err(|error| error_response(StatusCode::INTERNAL_SERVER_ERROR, &error))?;
    Ok(Json(PullSyncResponse { changes, has_more }))
}

async fn pull(
    State(state): State<Arc<AppState>>,
    Json(request): Json<PullSyncRequest>,
) -> Result<Json<PullSyncResponse>, Response> {
    pull_response(&state, request.since_hlc.as_deref(), Some(request.limit))
}

async fn pull_get(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PullQuery>,
) -> Result<Json<PullSyncResponse>, Response> {
    let since = query
        .since
        .as_deref()
        .filter(|value| !value.trim().is_empty());
    let _peer_id = query.peer_id;
    pull_response(&state, since, query.limit)
}

async fn push(
    State(state): State<Arc<AppState>>,
    Json(request): Json<PushSyncRequest>,
) -> Result<Json<PushSyncResponse>, Response> {
    if request.changes.len() > (MAX_PULL_LIMIT * 5) as usize {
        return Err(error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "push batch is too large",
        ));
    }
    if request
        .changes
        .iter()
        .any(|change| change.origin_device_id != request.origin_device_id)
    {
        return Err(error_response(
            StatusCode::BAD_REQUEST,
            "all changes must originate from origin_device_id",
        ));
    }

    let rows: Vec<db::HlcChangeRow> = request
        .changes
        .into_iter()
        .map(|change| db::HlcChangeRow {
            hlc: change.hlc,
            table_name: change.table_name,
            row_id: change.row_id,
            column_name: change.column_name,
            value_json: change.value_json,
            origin_device_id: change.origin_device_id,
            applied_locally: 0,
        })
        .collect();

    let guard = state
        .db
        .lock()
        .map_err(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "database lock poisoned"))?;
    let Some(conn) = guard.as_ref() else {
        return Err(error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "local database is locked (no SQLCipher key configured)",
        ));
    };
    let summary = db::apply_remote_changes(conn, &rows)
        .map_err(|error| error_response(StatusCode::BAD_REQUEST, &error))?;
    let server_max_hlc = db::max_hlc(conn)
        .map_err(|error| error_response(StatusCode::INTERNAL_SERVER_ERROR, &error))?;
    drop(guard);
    if summary.accepted_changes > 0 || summary.conflicts_resolved > 0 {
        if let Some(handle) = state.app_handle.get() {
            let _ = handle.emit(
                "pita-sync-applied",
                serde_json::json!({
                    "acceptedChanges": summary.accepted_changes,
                    "appliedColumns": summary.applied_columns,
                    "newRows": summary.new_rows,
                    "conflictsResolved": summary.conflicts_resolved,
                }),
            );
        }
    }
    Ok(Json(PushSyncResponse {
        accepted_count: summary.accepted_changes,
        server_max_hlc: server_max_hlc.clone(),
        current_hlc: server_max_hlc,
    }))
}

fn is_valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn media_path(state: &AppState, sha256: &str) -> PathBuf {
    let shard = &sha256[0..2];
    state.media_dir.join(shard).join(sha256)
}

async fn head_media(
    State(state): State<Arc<AppState>>,
    AxumPath(sha256): AxumPath<String>,
) -> StatusCode {
    if !is_valid_sha256(&sha256) {
        return StatusCode::BAD_REQUEST;
    }
    if media_path(&state, &sha256).is_file() {
        StatusCode::OK
    } else {
        StatusCode::NOT_FOUND
    }
}

async fn get_media(
    State(state): State<Arc<AppState>>,
    AxumPath(sha256): AxumPath<String>,
) -> Result<Response, Response> {
    if !is_valid_sha256(&sha256) {
        return Err(error_response(StatusCode::BAD_REQUEST, "invalid sha256"));
    }
    let bytes = match tokio::fs::read(media_path(&state, &sha256)).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(error_response(StatusCode::NOT_FOUND, "media not found"));
        }
        Err(error) => {
            return Err(error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &error.to_string(),
            ));
        }
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (
                header::CACHE_CONTROL,
                "public, max-age=31536000, immutable",
            ),
        ],
        bytes,
    )
        .into_response())
}

    async fn put_media(
        State(state): State<Arc<AppState>>,
        AxumPath(sha256): AxumPath<String>,
        body: Bytes,
    ) -> Result<StatusCode, Response> {
        if !is_valid_sha256(&sha256) {
            return Err(error_response(StatusCode::BAD_REQUEST, "invalid sha256"));
        }
        if body.len() > MAX_MEDIA_BYTES {
            return Err(error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "media exceeds size limit",
            ));
        }
        let digest = hex::encode(Sha256::digest(&body));
        if digest != sha256 {
            return Err(error_response(
                StatusCode::BAD_REQUEST,
                "sha256 mismatch: bytes do not match the path digest",
            ));
        }

        let path = media_path(&state, &sha256);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| {
                    error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string())
                })?;
        }
        let temp_path = path.with_extension(format!("{}.tmp", std::process::id()));
        tokio::fs::write(&temp_path, &body)
            .await
            .map_err(|error| error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()))?;
        tokio::fs::rename(&temp_path, &path)
            .await
            .map_err(|error| error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()))?;
        Ok(StatusCode::CREATED)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn test_state() -> Arc<AppState> {
            Arc::new(AppState {
                device_id: "desktop-test".to_string(),
                app_version: "0.1.0".to_string(),
                schema_version: db::SCHEMA_VERSION,
                db: Mutex::new(None),
                sync_secret: RwLock::new(Some("test-pairing-secret-1234".to_string())),
                media_dir: std::env::temp_dir().join("pita-test-media"),
                data_dir: std::env::temp_dir().join("pita-test-data"),
                listener: Mutex::new(ListenerControl {
                    bind: String::new(),
                    bound_addr: None,
                    running: false,
                    status: "stopped".to_string(),
                    error: None,
                    shutdown: None,
                    generation: 0,
                }),
                peers: Mutex::new(BTreeMap::new()),
                app_handle: std::sync::OnceLock::new(),
                changes_tx: broadcast::channel(64).0,
                shutdown_tx: broadcast::channel(8).0,
            })
        }

        fn free_local_port() -> u16 {
            let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe bind");
            probe.local_addr().expect("probe addr").port()
        }

        fn wait_for_status(state: &Arc<AppState>, predicate: impl Fn(&ListenerStatus) -> bool) -> ListenerStatus {
            for _ in 0..100 {
                let status = listener_status(state).expect("listener status");
                if predicate(&status) {
                    return status;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            listener_status(state).expect("listener status")
        }

        #[test]
        fn notify_changes_available_broadcasts_event() {
            let state = test_state();
            let mut receiver = state.changes_tx.subscribe();
            state.notify_changes_available();
            let payload = receiver.try_recv().expect("broadcast event");
            let value: serde_json::Value = serde_json::from_str(&payload).expect("event json");
            assert_eq!(value["type"], "changes_available");
        }

        #[test]
        fn listener_can_start_stop_and_restart_on_a_new_port() {
            let state = test_state();
            let first_port = free_local_port();
            start_listener(&state, format!("127.0.0.1:{first_port}")).expect("start listener");
            let running = wait_for_status(&state, |status| status.status == "running");
            assert!(running.running);
            assert_eq!(
                running.bound_addr.as_deref(),
                Some(format!("127.0.0.1:{first_port}").as_str())
            );

            let stopped = stop_listener(&state).expect("stop listener");
            assert!(!stopped.running);
            assert_eq!(stopped.status, "stopped");

            let second_port = free_local_port();
            start_listener(&state, format!("127.0.0.1:{second_port}")).expect("restart listener");
            let restarted = wait_for_status(&state, |status| status.status == "running");
            assert!(restarted.running);
            assert_eq!(
                restarted.bound_addr.as_deref(),
                Some(format!("127.0.0.1:{second_port}").as_str())
            );
            stop_listener(&state).expect("final stop");
            let final_status = wait_for_status(&state, |status| !status.running);
            assert_eq!(final_status.status, "stopped");
        }
    }
