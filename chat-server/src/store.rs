//! 数据访问：直读 PHP 站点库（只读，绝不反向写配置）。
//! 鉴权令牌消费（realtime_tokens）是唯一写操作——由 PHP 签发的一次性令牌，用后即删。

use mysql_async::prelude::*;
use serde_json::json;
use tracing::{debug, warn};

use crate::config::Config;

pub type Pool = mysql_async::Pool;

pub fn new_pool(cfg: &Config) -> Pool {
    let opts = mysql_async::OptsBuilder::from_url(mysql_async::Url::new(&cfg.mysql_url()).expect("DB URL"))
        .conn_pool_max(10)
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
        other => json!(other.to_string()),
    }
}

/// 行转 JSON（列名 → 值）
fn row_to_json(row: mysql_async::Row) -> serde_json::Value {
    let columns = row.columns_ref().to_vec();
    let mut map = serde_json::Map::new();
    for col in columns {
        let name = col.name_str().into_owned();
        let value = value_to_json(&row.take::<mysql_async::Value>(&name).unwrap_or(mysql_async::Value::NULL));
        map.insert(name, value);
    }
    serde_json::Value::Object(map)
}

/// 校验并消费一次性 WS 连接令牌，返回 user_id
pub async fn consume_token(pool: &Pool, cfg: &Config, token: &str) -> Result<Option<u64>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let t = cfg.table("realtime_tokens");
    let query = format!(
        "SELECT id, user_id FROM {t} WHERE token = ? AND expires_at > NOW(3) LIMIT 1"
    );
    let row: Option<(u64, u64)> = query(query.as_str())
        .bind(token)
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    match row {
        Some((id, uid)) => {
            let del = format!("DELETE FROM {t} WHERE id = ?");
            query(del.as_str())
                .bind(id)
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
    let q = format!(
        "SELECT m.id, m.sender_id, m.receiver_id, m.content, m.msg_type, m.attachment_id, m.is_read, \
                m.is_recalled, m.recalled_at, m.created_at, \
                u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar, \
                a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, \
                (a.thumb_name IS NOT NULL) AS att_has_thumb \
         FROM {m} m JOIN {u} u ON u.id = m.sender_id LEFT JOIN {a} a ON a.id = m.attachment_id \
         WHERE (m.sender_id = :uid OR m.receiver_id = :uid) AND m.id > :after AND m.is_deleted = 0 \
           AND (m.sender_id <> :uid OR m.sender_deleted = 0) \
           AND (m.receiver_id <> :uid OR m.receiver_deleted = 0) \
         ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<mysql_async::Row> = query(q.as_str())
        .bind(("uid", uid))
        .bind(("after", after_id))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn max_private_id(pool: &Pool, cfg: &Config) -> Result<u64, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let v: u64 = query(format!("SELECT COALESCE(MAX(id), 0) FROM {m}").as_str())
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    Ok(v)
}

/// 我所在的群
pub async fn my_group_ids(pool: &Pool, cfg: &Config, uid: u64) -> Result<Vec<u64>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let gm = cfg.table("group_members");
    let q = format!("SELECT group_id FROM {gm} WHERE user_id = :uid");
    let rows: Vec<u64> = query(q.as_str())
        .bind(("uid", uid))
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
    let q = format!(
        "SELECT m.id, m.group_id, m.sender_id, m.content, m.msg_type, m.attachment_id, m.is_recalled, m.created_at, \
                u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar, \
                a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, \
                (a.thumb_name IS NOT NULL) AS att_has_thumb \
         FROM {m} m JOIN {u} u ON u.id = m.sender_id LEFT JOIN {a} a ON a.id = m.attachment_id \
         LEFT JOIN {d} d ON d.message_id = m.id AND d.user_id = :uid \
         WHERE m.group_id IN ({ids}) AND m.id > :after AND m.is_deleted = 0 AND d.id IS NULL \
         ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<mysql_async::Row> = query(q.as_str())
        .bind(("uid", uid))
        .bind(("after", after_id))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn max_group_id(pool: &Pool, cfg: &Config) -> Result<u64, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("group_messages");
    let v: u64 = query(format!("SELECT COALESCE(MAX(id), 0) FROM {m}").as_str())
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    Ok(v)
}

/// 状态变化（撤回 / 审核删除）：单聊
pub async fn private_updates(pool: &Pool, cfg: &Config, uid: u64, since: &str) -> Result<Vec<serde_json::Value>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let m = cfg.table("messages");
    let q = format!(
        "SELECT m.id, m.sender_id, m.receiver_id, m.is_recalled, m.is_deleted, m.updated_at \
         FROM {m} m WHERE (m.sender_id = :uid OR m.receiver_id = :uid) \
         AND m.updated_at > :since - INTERVAL 1 SECOND ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<mysql_async::Row> = query(q.as_str())
        .bind(("uid", uid))
        .bind(("since", since.to_string()))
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
    let q = format!(
        "SELECT m.id, m.group_id, m.sender_id, m.is_recalled, m.is_deleted, m.updated_at \
         FROM {m} m JOIN {gm} gm ON gm.group_id = m.group_id AND gm.user_id = :uid \
         WHERE m.updated_at > :since - INTERVAL 1 SECOND ORDER BY m.id ASC LIMIT 100"
    );
    let rows: Vec<mysql_async::Row> = query(q.as_str())
        .bind(("uid", uid))
        .bind(("since", since.to_string()))
        .fetch_all(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(row_to_json).collect())
}

pub async fn now_ms(pool: &Pool) -> Result<String, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let v: Option<String> = query("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f')")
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
    let gm_tbl = cfg.table("group_messages");
    let gm = cfg.table("group_members");
    let fr = cfg.table("friend_requests");
    let q = format!(
        "SELECT \
           (SELECT COUNT(*) FROM {m} m \
             JOIN {su} su ON su.id = m.sender_id AND su.is_banned = 0 \
             JOIN {f} f ON f.user_id = :uid AND f.friend_id = m.sender_id AND f.is_muted = 0 AND f.is_blacklisted = 0 \
             WHERE m.receiver_id = :uid AND m.is_read = 0 AND m.is_deleted = 0 AND m.is_recalled = 0 AND m.receiver_deleted = 0) \
           + \
           (SELECT COUNT(*) FROM {gm_tbl} gmt \
             JOIN {gm} me ON me.group_id = gmt.group_id AND me.user_id = :uid AND me.is_muted = 0 AND me.is_blocked = 0 \
             WHERE gmt.id > me.last_read_id AND gmt.sender_id <> :uid AND gmt.is_deleted = 0 AND gmt.is_recalled = 0) AS unread, \
           (SELECT COUNT(*) FROM {fr} WHERE to_user_id = :uid AND status = 'pending') AS requests"
    );
    let row: Option<(u64, u64)> = query(q.as_str())
        .bind(("uid", uid))
        .first(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(row.unwrap_or((0, 0)))
}

/// 读取站点设置（settings 表键值对；PHP 后台为唯一配置源，本服务只读）
pub async fn load_settings(pool: &Pool, cfg: &Config) -> Result<Vec<(String, String)>, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let s = cfg.table("settings");
    let rows: Vec<(String, String)> = query(format!("SELECT name, value FROM {s}").as_str())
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
