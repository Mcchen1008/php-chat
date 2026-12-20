//! 数据访问：直读 PHP 站点库（只读，绝不反向写配置）。
//! 鉴权令牌消费（realtime_tokens）是唯一写操作——由 PHP 签发的一次性令牌，用后即删。
//!
//! API 约定（mysql_async 0.34）：`use mysql_async::prelude::*;` 提供
//! `With`（`.with(params)`）与 `Queryable`（`.fetch_all/.first/.execute`）——
//! SQL 用 `?` 位置占位符，参数用元组。

use mysql_async::prelude::*;
use mysql_async::Row;
use serde_json::json;
use tracing::{debug, warn};

use crate::config::Config;

pub type Pool = mysql_async::Pool;

pub fn new_pool(cfg: &Config) -> Pool {
    let opts = mysql_async::OptsBuilder::new()
        .ip_or_hostname(Some(cfg.db_host.clone()))
        .tcp_port(cfg.db_port)
        .user(Some(cfg.db_user.clone()))
        .pass(Some(cfg.db_pass.clone()))
        .db_name(Some(cfg.db_name.clone()))
        .pool_opts(mysql_async::PoolConstraints::new(2, 12).unwrap_or_default().into())
        .tcp_keepalive(Some(std::time::Duration::from_secs(30)));
    mysql_async::Pool::new(opts)
}

fn value_to_json(v: &mysql_async::Value) -> serde_json::Value {
    use mysql_async::Value as V;
    match v {
        V::NULL => serde_json::Value::Null,
        V::Bytes(b) => serde_json::Value::String(String::from_utf8_lossy(b).into_owned()),
        V::Int(i) => json!(i),
        V::UInt(u) => json!(u),
        V::Float(f) => json!(f),
        V::Double(d) => json!(d),
        other => json!(format!("{:?}", other)),
    }
}

/// 行转 JSON（列名 → 值）
fn row_to_json(mut row: Row) -> serde_json::Value {
    let names: Vec<String> = row.columns_ref().iter().map(|c| c.name_str().into_owned()).collect();
    let mut map = serde_json::Map::new();
    for name in &names {
        let value = row
            .take::<mysql_async::Value>(name.as_str())
            .map(|v| value_to_json(&v))
            .unwrap_or(serde_json::Value::Null);
        map.insert(name.clone(), value);
    }
    serde_json::Value::Object(map)
}

/// 校验并消费一次性 WS 连接令牌，返回 user_id
pub async fn consume_token(pool: &Pool, cfg: &Config, token: &str) -> Result<Option<u64>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let t = cfg.table("realtime_tokens");
    let sql = format!("SELECT id, user_id FROM {t} WHERE token = ? AND expires_at > NOW(3) LIMIT 1");
    let row: Option<(u64, u64)> = sql
        .with((token,))
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    match row {
        Some((id, uid)) => {
            let del = format!("DELETE FROM {t} WHERE id = ?");
            del.with((id,))
                .execute(&mut conn)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Some(uid))
        }
        None => Ok(None),
    }
}

/// 新私聊消息（含发送者与附件元数据，与 REST 下发结构对齐）
pub async fn private_messages(pool: &Pool, cfg: &Config, uid: u64, after_id: u64) -> Result<Vec<serde_json::Value>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let u = cfg.table("users");
    let a = cfg.table("attachments");
    let sql = format!(
        "SELECT m.id, m.sender_id, m.receiver_id, m.content, m.msg_type, m.attachment_id, m.is_read, \
                m.is_recalled, m.recalled_at, m.created_at, \
                u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar, \
                a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, \
                (a.thumb_name IS NOT NULL) AS att_has_thumb \
         FROM {m} m JOIN {u} u ON u.id = m.sender_id LEFT JOIN {a} a ON a.id = m.attachment_id \
         WHERE (m.sender_id = ? OR m.receiver_id = ?) AND m.id > ? AND m.is_deleted = 0 \
           AND (m.sender_id <> ? OR m.sender_deleted = 0) \
           AND (m.receiver_id <> ? OR m.receiver_deleted = 0) \
         ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<Row> = sql
        .with((uid, uid, after_id, uid, uid))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn max_private_id(pool: &Pool, cfg: &Config) -> Result<u64, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let v: Option<u64> = format!("SELECT COALESCE(MAX(id), 0) FROM {m}")
        .with(())
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(v.unwrap_or(0))
}

/// 我所在的群
pub async fn my_group_ids(pool: &Pool, cfg: &Config, uid: u64) -> Result<Vec<u64>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let gm = cfg.table("group_members");
    let sql = format!("SELECT group_id FROM {gm} WHERE user_id = ?");
    let rows: Vec<u64> = sql
        .with((uid,))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// 新群消息（我所在群、id 大于全局游标、排除我单侧删除的）
pub async fn group_messages(pool: &Pool, cfg: &Config, uid: u64, group_ids: &[u64], after_id: u64) -> Result<Vec<serde_json::Value>, String> {
    if group_ids.is_empty() {
        return Ok(vec![]);
    }
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("group_messages");
    let u = cfg.table("users");
    let a = cfg.table("attachments");
    let d = cfg.table("group_message_deletes");
    let ids = group_ids.iter().map(|g| g.to_string()).collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT m.id, m.group_id, m.sender_id, m.content, m.msg_type, m.attachment_id, m.is_recalled, m.created_at, \
                u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar, \
                a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, \
                (a.thumb_name IS NOT NULL) AS att_has_thumb \
         FROM {m} m JOIN {u} u ON u.id = m.sender_id LEFT JOIN {a} a ON a.id = m.attachment_id \
         LEFT JOIN {d} d ON d.message_id = m.id AND d.user_id = ? \
         WHERE m.group_id IN ({ids}) AND m.id > ? AND m.is_deleted = 0 AND d.id IS NULL \
         ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<Row> = sql
        .with((uid, after_id))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn max_group_id(pool: &Pool, cfg: &Config) -> Result<u64, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("group_messages");
    let v: Option<u64> = format!("SELECT COALESCE(MAX(id), 0) FROM {m}")
        .with(())
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(v.unwrap_or(0))
}

/// 状态变化（撤回 / 审核删除）：单聊
pub async fn private_updates(pool: &Pool, cfg: &Config, uid: u64, since: &str) -> Result<Vec<serde_json::Value>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let sql = format!(
        "SELECT m.id, m.sender_id, m.receiver_id, m.is_recalled, m.is_deleted, m.updated_at \
         FROM {m} m WHERE (m.sender_id = ? OR m.receiver_id = ?) \
         AND m.updated_at > ? - INTERVAL 1 SECOND ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<Row> = sql
        .with((uid, uid, since))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

/// 状态变化：群聊
pub async fn group_updates(pool: &Pool, cfg: &Config, uid: u64, since: &str) -> Result<Vec<serde_json::Value>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("group_messages");
    let gm = cfg.table("group_members");
    let sql = format!(
        "SELECT m.id, m.group_id, m.sender_id, m.is_recalled, m.is_deleted, m.updated_at \
         FROM {m} m JOIN {gm} gm ON gm.group_id = m.group_id AND gm.user_id = ? \
         WHERE m.updated_at > ? - INTERVAL 1 SECOND ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<Row> = sql
        .with((uid, since))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn now_ms(pool: &Pool) -> Result<String, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let v: Option<String> = "SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f')"
        .with(())
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(v.unwrap_or_default())
}

/// 未读角标（与 PHP badges 接口同一口径）
pub async fn badges(pool: &Pool, cfg: &Config, uid: u64) -> Result<(u64, u64), String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let su = cfg.table("users");
    let f = cfg.table("friendships");
    let gmt = cfg.table("group_messages");
    let gm = cfg.table("group_members");
    let fr = cfg.table("friend_requests");
    let sql = format!(
        "SELECT \
           (SELECT COUNT(*) FROM {m} msg \
             JOIN {su} su ON su.id = msg.sender_id AND su.is_banned = 0 \
             JOIN {f} f ON f.user_id = ? AND f.friend_id = msg.sender_id AND f.is_muted = 0 AND f.is_blacklisted = 0 \
             WHERE msg.receiver_id = ? AND msg.is_read = 0 AND msg.is_deleted = 0 AND msg.is_recalled = 0 AND msg.receiver_deleted = 0) \
           + \
           (SELECT COUNT(*) FROM {gmt} g2 \
             JOIN {gm} me ON me.group_id = g2.group_id AND me.user_id = ? AND me.is_muted = 0 AND me.is_blocked = 0 \
             WHERE g2.id > me.last_read_id AND g2.sender_id <> ? AND g2.is_deleted = 0 AND g2.is_recalled = 0) AS unread, \
           (SELECT COUNT(*) FROM {fr} WHERE to_user_id = ? AND status = 'pending') AS requests"
    );
    let row: Option<(u64, u64)> = sql
        .with((uid, uid, uid, uid, uid))
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(row.unwrap_or((0, 0)))
}

/// 读取站点设置（settings 表键值对；PHP 后台为唯一配置源，本服务只读）
pub async fn load_settings(pool: &Pool, cfg: &Config) -> Result<Vec<(String, String)>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let s = cfg.table("settings");
    let sql = format!("SELECT name, value FROM {s}");
    let rows: Vec<(String, String)> = sql
        .with(())
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    debug!(count = rows.len(), "settings loaded");
    Ok(rows)
}

pub async fn log_error(context: &str, err: &str) {
    // 失败有记录：输出到日志（重试由 PHP 侧统一发信入口负责）
    warn!(context, error = err, "chat-server operation failed");
}
