//! chat-server 配置：全部来自环境变量（Docker 注入 / 手动部署导出）。
//! 站点业务配置（邮件模板、限流等）不在这里维护——PHP 后台是唯一配置源，
//! 本服务仅直读 PHP 站点的 MySQL（settings 表），并通过内部接口接收重载通知。

use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    /// WS 监听地址（对外，Nginx 反代或直连）
    pub ws_bind: String,
    /// 内部 HTTP API 监听地址（健康检查 / 邮件代发 / 配置重载；只监听本机或内网）
    pub api_bind: String,
    /// 内部接口鉴权 key（空 = 不校验；仅限内网部署时使用）
    pub internal_key: String,
    /// MySQL 连接参数（与 PHP config.php 同一站点库）
    pub db_host: String,
    pub db_port: u16,
    pub db_name: String,
    pub db_user: String,
    pub db_pass: String,
    /// 表前缀（与安装向导一致）
    pub db_prefix: String,
    /// 每连接 DB 轮询间隔（毫秒）
    pub poll_ms: u64,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let get = |k: &str, d: &str| env::var(k).unwrap_or_else(|_| d.to_string());
        let get_trim = |k: &str, d: &str| get(k, d).trim().to_string();

        let db_port: u16 = get("CHATSERVER_DB_PORT", "3306")
            .trim()
            .parse()
            .map_err(|_| "CHATSERVER_DB_PORT 不合法".to_string())?;
        let poll_ms: u64 = get("CHATSERVER_POLL_MS", "700")
            .trim()
            .parse()
            .map_err(|_| "CHATSERVER_POLL_MS 不合法".to_string())?;

        Ok(Self {
            ws_bind: get_trim("CHATSERVER_WS_BIND", "0.0.0.0:8081"),
            api_bind: get_trim("CHATSERVER_API_BIND", "127.0.0.1:8082"),
            internal_key: get_trim("CHATSERVER_INTERNAL_KEY", ""),
            db_host: get_trim("CHATSERVER_DB_HOST", "127.0.0.1"),
            db_port,
            db_name: get_trim("CHATSERVER_DB_NAME", "php_chat"),
            db_user: get_trim("CHATSERVER_DB_USER", "root"),
            db_pass: get("CHATSERVER_DB_PASS", ""),
            db_prefix: get_trim("CHATSERVER_DB_PREFIX", ""),
            poll_ms,
        })
    }

    pub fn mysql_url(&self) -> String {
        // mysql_async URL 形式；密码内特殊字符由 crate 处理
        format!(
            "mysql://{}:{}@{}:{}/{}",
            self.db_user, self.db_pass, self.db_host, self.db_port, self.db_name
        )
    }

    /// 表名加前缀（与 PHP Db::rewriteSql 同一约定）
    pub fn table(&self, name: &str) -> String {
        format!("`{}{}`", self.db_prefix, name)
    }
}
