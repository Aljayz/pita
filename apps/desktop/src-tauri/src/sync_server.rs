use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::{Body, Bytes},
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, head, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tower_http::limit::RequestBodyLimitLayer;

use crate::db;

pub const DEFAULT_SYNC_PORT: u16 = 47821;
pub const DEFAULT_PULL_LIMIT: u32 = 500;
pub const MAX_PULL_LIMIT: u32 = 1000;
pub const MAX_TIMESTAMP_DRIFT_SECS: u64 = 120;
pub const MAX_MEDIA_BYTES: usize = 16 * 1024 * 1024;

pub struct AppState {
    pub device_id: String,
    pub app_version: String,
    pub schema_version: u32,
    pub db: Mutex<Option<Connection>>,
    pub sync_secret: Option<String>,
    pub media_dir: PathBuf,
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

/// Start the embedded Axum listener (bound to localhost by default, or to the
/// desktop's Tailscale address via PITA_TAILSCALE_BIND).
pub async fn serve(bind: String, state: Arc<AppState>) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .map_err(|error| format!("failed to bind {bind}: {error}"))?;

    let protected = Router::new()
        .route("/v1/sync/pull", post(pull))
        .route("/v1/sync/push", post(push))
        .route("/api/v1/sync/pull", get(pull_get))
        .route("/api/v1/sync/push", post(push))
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

    let app = Router::new()
        .route("/v1/health", get(health))
        .merge(protected)
        .with_state(state);

    axum::serve(listener, app)
        .await
        .map_err(|error| error.to_string())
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
    let Some(secret) = state.sync_secret.as_deref() else {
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

    Ok(next.run(request).await)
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
