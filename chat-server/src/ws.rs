//! WebSocket 实时推送（axum + tokio）。
//!
//! 设计与 PHP 内置推送服务（tools/ws_server.php）一致：
//!  - 鉴权：PHP 签发的一次性令牌（realtime_tokens 表，用后即删），URL 查询参数传入，
//!    握手前校验（无效直接 401）；
//!  - 游标：私聊 = 全局 MAX(messages.id)，群聊 = 全局 MAX(group_messages.id)
//!    （全局游标天然覆盖"连接后新入群"的竞态），状态变化按 updated_at 时间游标；
//!  - 推送事件：message（新消息，结构同 REST 下发）、update（撤回/删除）、unread（变化才推）；
//!  - 历史不回放：断线补偿由 REST after_id 增量拉取兜底；
//!  - 心跳：客户端 ping 文本帧 → pong；WS 层 Ping 自动 Pong。

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tracing::{info, warn};

use crate::config::Config;
use crate::store;

pub struct WsState {
    pub pool: store::Pool,
    pub cfg: Config,
    pub clients: Arc<AtomicUsize>,
}

pub fn router(state: Arc<WsState>) -> Router {
    Router::new()
        .route("/ws", get(ws_handler))
        .route("/", get(ws_handler))
        .with_state(state)
}

#[derive(serde::Deserialize)]
struct WsQuery {
    token: String,
}

async fn ws_handler(
    State(state): State<Arc<WsState>>,
    Query(q): Query<WsQuery>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let uid = match store::consume_token(&state.pool, &state.cfg, &q.token).await {
        Ok(Some(uid)) => uid,
        Ok(None) => {
            warn!("ws token invalid or expired");
            return axum::http::StatusCode::UNAUTHORIZED.into_response();
        }
        Err(e) => {
            warn!(error = %e, "ws token check failed");
            return axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    upgrade.on_upgrade(move |socket| connection(socket, state, uid)).into_response()
}

/// 单连接：初始化游标 → 轮询推送循环（DB 异常不中断连接）
async fn connection(socket: WebSocket, state: Arc<WsState>, uid: u64) {
    state.clients.fetch_add(1, Ordering::Relaxed);
    info!(uid, "ws connected");

    let (mut sender, mut receiver) = socket.split();

    // 初始游标：不回放历史（REST 首次加载兜底）
    let mut cursor = store::max_private_id(&state.pool, &state.cfg).await.unwrap_or(0);
    let mut gcursor = store::max_group_id(&state.pool, &state.cfg).await.unwrap_or(0);
    let mut last_check = store::now_ms(&state.pool).await.unwrap_or_default();
    let mut last_badge = String::new();

    let poll_every = std::time::Duration::from_millis(state.cfg.poll_ms.max(150));
    let mut poll_tick = tokio::time::interval(poll_every);
    poll_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            frame = receiver.next() => {
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                            if v.get("type").and_then(|t| t.as_str()) == Some("ping") {
                                let _ = sender.send(Message::Text(
                                    json!({"type":"pong","t": now_secs()}).to_string()
                                )).await;
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = sender.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(e)) => {
                        warn!(uid, error = %e, "ws recv error");
                        break;
                    }
                    _ => {}
                }
            }
            _ = poll_tick.tick() => {
                if let Err(e) = poll_and_push(
                    &mut sender, &state, uid,
                    &mut cursor, &mut gcursor, &mut last_check, &mut last_badge,
                ).await {
                    warn!(uid, error = %e, "poll push failed");
                }
            }
        }
    }
    state.clients.fetch_sub(1, Ordering::Relaxed);
    info!(uid, "ws disconnected");
}

/// 轮询一轮并推送：新私聊 → 新群聊 → 状态变化 → 未读角标（变化才推）
async fn poll_and_push(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    state: &Arc<WsState>,
    uid: u64,
    cursor: &mut u64,
    gcursor: &mut u64,
    last_check: &mut String,
    last_badge: &mut String,
) -> Result<(), String> {
    // 1. 新私聊消息
    let rows = store::private_messages(&state.pool, &state.cfg, uid, *cursor).await?;
    for m in rows {
        let id = m.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let ev = json!({"type": "message", "scope": "private", "message": m});
        send(sender, &ev).await?;
        if id > *cursor {
            *cursor = id;
        }
    }
    if *cursor < store::max_private_id(&state.pool, &state.cfg).await? {
        *cursor = store::max_private_id(&state.pool, &state.cfg).await?;
    }

    // 2. 新群消息（我所在群，全局游标）
    let groups = store::my_group_ids(&state.pool, &state.cfg, uid).await?;
    if !groups.is_empty() {
        let rows = store::group_messages(&state.pool, &state.cfg, uid, &groups, *gcursor).await?;
        for m in rows {
            let id = m.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
            let ev = json!({"type": "message", "scope": "group", "message": m});
            send(sender, &ev).await?;
            if id > *gcursor {
                *gcursor = id;
            }
        }
    }
    let gmax = store::max_group_id(&state.pool, &state.cfg).await?;
    if *gcursor < gmax {
        *gcursor = gmax;
    }

    // 3. 状态变化（撤回 / 审核删除）
    let updates = store::private_updates(&state.pool, &state.cfg, uid, last_check).await?;
    if !updates.is_empty() {
        send(sender, &json!({"type": "update", "scope": "private", "items": updates})).await?;
    }
    let gupdates = store::group_updates(&state.pool, &state.cfg, uid, last_check).await?;
    if !gupdates.is_empty() {
        send(sender, &json!({"type": "update", "scope": "group", "items": gupdates})).await?;
    }
    *last_check = store::now_ms(&state.pool).await?;

    // 4. 未读角标（变化才推）
    let (unread, requests) = store::badges(&state.pool, &state.cfg, uid).await?;
    let badge_key = format!("{}:{}", unread, requests);
    if badge_key != *last_badge {
        *last_badge = badge_key;
        send(sender, &json!({"type": "unread", "unread": unread, "requests": requests})).await?;
    }
    Ok(())
}

async fn send(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    event: &serde_json::Value,
) -> Result<(), String> {
    let text = event.to_string();
    sender
        .send(Message::Text(text))
        .await
        .map_err(|e| format!("ws send failed: {}", e))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
