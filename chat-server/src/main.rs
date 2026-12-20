//! chat-server —— IM Chat 长期副服务（Rust）。
//!
//! 定位：PHP 的长期副项目，后续新能力（实时推送、离线通知、任务调度、文件处理、
//! 搜索索引、安全风控等）都往这里放。P0.5 落地：
//!   1. WebSocket 实时推送（与 PHP 内置推送服务同构，可互相替换）；
//!   2. 邮件代发（内部 HTTP 接口，幂等 + 失败回报，PHP 统一发信入口调用）；
//!   3. 健康检查（PHP 后台「测试连通」用）；
//!   4. 配置直读 PHP 站点库（PHP 后台是唯一配置源，本服务只读；配置重载经内部接口通知）。
//!
//! 运行方式：
//!   - Docker 单容器内由 supervisord 拉起；手动部署：设置环境变量后 `chat-server` 启动；
//!   - WS 对外（Nginx /ws/ 反代），内部 API 只监听 127.0.0.1 / 内网。
//!
//! 环境变量：见 config.rs（CHATSERVER_*）。

mod config;
mod mail;
mod store;
mod ws;

use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tracing::{error, info};

const VERSION: &str = env!("CARGO_PKG_VERSION");

struct AppState {
    pool: store::Pool,
    cfg: config::Config,
    started: Instant,
    ws_clients: Arc<AtomicUsize>,
}

/// 内部接口鉴权（CHATSERVER_INTERNAL_KEY 非空时校验 X-Internal-Key）
fn check_internal_key(state: &AppState, headers: &HeaderMap) -> bool {
    if state.cfg.internal_key.is_empty() {
        return true;   // 未设置 = 不校验（仅限本机/内网监听）
    }
    headers
        .get("X-Internal-Key")
        .and_then(|v| v.to_str().ok())
        .map(|v| v == state.cfg.internal_key)
        .unwrap_or(false)
}

async fn internal_auth_middleware(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    if !check_internal_key(&state, &headers) {
        return axum::http::StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(req).await
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cfg = match config::Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            error!(error = %e, "config error");
            std::process::exit(1);
        }
    };
    info!(ws = %cfg.ws_bind, api = %cfg.api_bind, db = %format!("{}:{}/{}", cfg.db_host, cfg.db_port, cfg.db_name), prefix = %cfg.db_prefix, "chat-server starting");

    let pool = store::new_pool(&cfg);
    // 启动时验证 DB 可用并直读站点设置（PHP 后台是唯一配置源）
    match store::load_settings(&pool, &cfg).await {
        Ok(rows) => info!(count = rows.len(), "settings loaded from PHP site DB"),
        Err(e) => error!(error = %e, "initial settings load failed (will retry on demand)"),
    }

    let ws_clients = Arc::new(AtomicUsize::new(0));
    let started = Instant::now();

    // ---------- 内部 HTTP API（健康检查 / 邮件代发 / 配置重载） ----------
    let app_state = Arc::new(AppState { pool: pool.clone(), cfg: cfg.clone(), started, ws_clients: ws_clients.clone() });
    let api_state = app_state.clone();
    let api_router: Router = Router::new()
        .route("/health", get(health))
        .route("/internal/mail/send", post(mail_send))
        .route("/internal/config/reload", post(config_reload))
        .layer(axum::middleware::from_fn_with_state(api_state, internal_auth_middleware))
        .with_state(app_state);
    let api_bind = cfg.api_bind.clone();
    tokio::spawn(async move {
        let listener = tokio::net::TcpListener::bind(&api_bind).await.expect("bind api port");
        info!(bind = %api_bind, "internal api listening");
        axum::serve(listener, api_router).await.expect("api serve");
    });

    // ---------- WS 服务（对外；Nginx /ws/ 反代或直连） ----------
    let ws_state = Arc::new(ws::WsState { pool, cfg, clients: ws_clients });
    let ws_router = ws::router(ws_state);
    let ws_bind = cfg.ws_bind.clone();
    let listener = tokio::net::TcpListener::bind(&ws_bind).await.expect("bind ws port");
    info!(bind = %ws_bind, "ws listening");

    // 优雅退出：SIGTERM/SIGINT
    let mut sigterm =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal");
    let mut sigint =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).expect("signal");
    tokio::select! {
        _ = axum::serve(listener, ws_router) => {}
        _ = sigterm.recv() => { info!("SIGTERM, exiting"); }
        _ = sigint.recv() => { info!("SIGINT, exiting"); }
    }
}

async fn health(axum::extract::State(state): axum::extract::State<Arc<AppState>>) -> Json<serde_json::Value> {
    Json(json!({
        "status": "ok",
        "version": VERSION,
        "uptime_s": state.started.elapsed().as_secs(),
        "ws_clients": state.ws_clients.load(Ordering::Relaxed),
    }))
}

async fn mail_send(
    axum::extract::State(state): axum::extract::State<Arc<AppState>>,
    Json(req): Json<mail::MailRequest>,
) -> axum::response::Response {
    let _ = &state;   // 预留：后续按请求内嵌 SMTP 配置；当前 SMTP 参数来自环境变量
    match mail::send_mail(&req).await {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(e) => {
            // 失败回报：PHP 统一发信入口记录 mail_logs 并负责重试
            (axum::http::StatusCode::UNPROCESSABLE_ENTITY, Json(json!({"ok": false, "error": e.0}))).into_response()
        }
    }
}

async fn config_reload(
    axum::extract::State(state): axum::extract::State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    // PHP 后台保存配置后通知本服务重载（本服务只读 PHP 站点库，绝不反向写）
    match store::load_settings(&state.pool, &state.cfg).await {
        Ok(rows) => Json(json!({"ok": true, "settings": rows.len()})),
        Err(e) => Json(json!({"ok": false, "error": e})),
    }
}
