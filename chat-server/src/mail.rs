//! 邮件代发（Rust SMTP 客户端，tokio + tokio-rustls）。
//!
//! 能力：明文 / STARTTLS / 隐式 SSL、AUTH LOGIN、UTF-8 编码头、multipart/alternative、
//!       点填充（RFC 5321 4.5.2）、多行响应解析与完整错误回报。
//! 幂等：message_id 内存去重，同一 key 重试不重发；失败自动解除幂等锁允许 PHP 重试。
//! TLS：默认校验 WebPKI 根证书；内网自签可设 CHATSERVER_SMTP_TLS_SKIP_VERIFY=1。
//! SMTP 参数来源：环境变量 CHATSERVER_SMTP_*（Docker 注入 / 手动部署导出）。

use base64::Engine;
use std::collections::HashSet;
use std::sync::Mutex;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::{rustls, TlsConnector};

/// 幂等去重（内存短窗口；PHP 侧 mail_logs / 重试机制为可靠兜底）
static SENT_IDS: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn claim_idempotent(message_id: &str) -> bool {
    let mut guard = SENT_IDS.lock().unwrap();
    let set = guard.get_or_insert_with(HashSet::new);
    if set.contains(message_id) {
        return false;
    }
    if set.len() >= 5000 {
        *set = HashSet::new();
    }
    set.insert(message_id.to_string());
    true
}

fn release_idempotent(message_id: &str) {
    if let Some(set) = SENT_IDS.lock().unwrap().as_mut() {
        set.remove(message_id);
    }
}

#[derive(Debug)]
pub struct MailSendError(pub String);
impl std::fmt::Display for MailSendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

#[derive(serde::Deserialize)]
pub struct MailRequest {
    pub message_id: String,
    pub to: String,
    pub subject: String,
    pub html: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub from_name: String,
}

pub async fn send_mail(req: &MailRequest) -> Result<(), MailSendError> {
    if !claim_idempotent(&req.message_id) {
        return Ok(());   // 幂等：已发送过，直接成功
    }
    let result = send_mail_inner(req).await;
    if let Err(e) = &result {
        release_idempotent(&req.message_id);   // 失败解除锁，允许重试
        tracing::warn!(to = %req.to, error = %e.0, "mail send failed");
    }
    result
}

fn smtp_env(name: &str) -> Result<String, MailSendError> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| MailSendError(format!("SMTP 参数未配置（{} 为空）", name)))
}

async fn send_mail_inner(req: &MailRequest) -> Result<(), MailSendError> {
    let host = smtp_env("CHATSERVER_SMTP_HOST")?;
    let port: u16 = std::env::var("CHATSERVER_SMTP_PORT")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(587);
    let encryption = std::env::var("CHATSERVER_SMTP_ENCRYPTION")
        .unwrap_or_else(|_| "tls".into())
        .trim()
        .to_lowercase();
    let username = std::env::var("CHATSERVER_SMTP_USERNAME").unwrap_or_default().trim().to_string();
    let password = std::env::var("CHATSERVER_SMTP_PASSWORD").unwrap_or_default();
    let from_email = smtp_env("CHATSERVER_SMTP_FROM_EMAIL")?;
    let to_addr = validate_addr(&req.to)?;

    if !matches!(encryption.as_str(), "none" | "tls" | "ssl") {
        return Err(MailSendError(format!("未知加密方式: {}（none/tls/ssl）", encryption)));
    }

    let tcp = TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|e| MailSendError(format!("SMTP 连接失败: {}", e)))?;
    tcp.set_nodelay(true).ok();

    let mut conn = if encryption == "ssl" {
        // 隐式 SSL：连接后立即升级 TLS，再开始 SMTP 对话
        let tls = tls_upgrade(tcp, &host).await?;
        Conn::new_tls(tls)
    } else {
        Conn::new_plain(tcp)
    };

    // EHLO → [STARTTLS + EHLO] → [AUTH LOGIN] → MAIL/RCPT/DATA/QUIT
    conn.expect(&[220], "连接").await?;
    conn.cmd("EHLO chat-server.local", &[250], "EHLO").await?;
    if use_starttls(&encryption) {
        conn.cmd("STARTTLS", &[220], "STARTTLS").await?;
        let tcp = conn.into_plain_tcp().ok_or_else(|| MailSendError("TLS 升级失败".into()))?;
        let tls = tls_upgrade(tcp, &host).await?;
        conn = Conn::new_tls(tls);
        conn.cmd("EHLO chat-server.local", &[250], "EHLO(TLS)").await?;
    }
    if !username.is_empty() {
        conn.cmd("AUTH LOGIN", &[334], "AUTH LOGIN 发起").await?;
        conn.raw(&base64::engine::general_purpose::STANDARD.encode(username.as_bytes())).await?;
        conn.expect(&[334], "AUTH LOGIN 用户名").await?;
        conn.raw(&base64::engine::general_purpose::STANDARD.encode(password.as_bytes())).await?;
        conn.expect(&[235], "AUTH LOGIN 认证").await?;
    }
    conn.cmd(&format!("MAIL FROM:<{}>", from_email), &[250], "MAIL FROM").await?;
    conn.cmd(&format!("RCPT TO:<{}>", to_addr), &[250, 251], "RCPT TO").await?;
    conn.cmd("DATA", &[354], "DATA").await?;

    // 报文（multipart/alternative：纯文本 + HTML）
    let boundary = format!("=_CHATSRV_{}", hex_random(12));
    let text = if req.text.is_empty() { strip_tags(&req.html) } else { req.text.clone() };
    let mut body = String::new();
    body.push_str(&format!("From: {} <{}>\r\n", encode_header_word(&req.from_name), from_email));
    body.push_str(&format!("To: <{}>\r\n", to_addr));
    body.push_str(&format!("Subject: {}\r\n", encode_header_word(&req.subject)));
    body.push_str(&format!("Date: {}\r\n", http_date()));
    body.push_str(&format!("Message-ID: <{}.@chat-server>\r\n", hex_random(12)));
    body.push_str("MIME-Version: 1.0\r\n");
    body.push_str(&format!("Content-Type: multipart/alternative; boundary=\"{}\"\r\n\r\n", boundary));
    body.push_str(&format!(
        "--{b}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
        chunk_b64(&text), b = boundary
    ));
    body.push_str(&format!(
        "--{b}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
        chunk_b64(&req.html), b = boundary
    ));
    body.push_str(&format!("--{}--\r\n", boundary));
    // 点填充（RFC 5321 4.5.2）+ DATA 终止点
    let stuffed = body.split('\n')
        .map(|l| if l.starts_with('.') { format!(".{}", l) } else { l.to_string() })
        .collect::<Vec<_>>()
        .join("\n");
    conn.raw(&stuffed).await?;
    conn.raw(".").await?;
    conn.expect(&[250], "投递").await?;
    conn.cmd("QUIT", &[221], "QUIT").await?;
    Ok(())
}

fn use_starttls(encryption: &str) -> bool {
    encryption == "tls"
}

/* ================= 流封装：明文 ↔ TLS 统一读写 ================= */

enum Stream {
    Plain(TcpStream),
    Tls(tokio_rustls::client::TlsStream<TcpStream>),
}

impl Stream {
    async fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Stream::Plain(s) => s.read(buf).await,
            Stream::Tls(s) => s.read(buf).await,
        }
    }
    async fn write_all(&mut self, buf: &[u8]) -> std::io::Result<()> {
        match self {
            Stream::Plain(s) => s.write_all(buf).await,
            Stream::Tls(s) => s.write_all(buf).await,
        }
    }
    async fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Stream::Plain(s) => s.flush().await,
            Stream::Tls(s) => s.flush().await,
        }
    }
}

/// 手动行缓冲（避免 BufReader 与流所有权冲突，TLS 升级时可整体接管）
struct Conn {
    stream: Stream,
    buf: Vec<u8>,
}

impl Conn {
    fn new_plain(tcp: TcpStream) -> Self {
        Self { stream: Stream::Plain(tcp), buf: Vec::new() }
    }
    fn new_tls(tls: tokio_rustls::client::TlsStream<TcpStream>) -> Self {
        Self { stream: Stream::Tls(tls), buf: Vec::new() }
    }
    /// STARTTLS 升级：交回底层 TcpStream（行缓冲必须已空）
    fn into_plain_tcp(mut self) -> Option<TcpStream> {
        if !self.buf.is_empty() {
            return None;
        }
        match self.stream {
            Stream::Plain(tcp) => Some(tcp),
            Stream::Tls(_) => None,
        }
    }

    async fn read_line(&mut self) -> Result<String, MailSendError> {
        loop {
            // 已缓冲内容中找完整行
            if let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
                let line = self.buf.drain(..=pos);
                let line = String::from_utf8_lossy(&line.collect::<Vec<u8>>()).trim_end().to_string();
                return Ok(line);
            }
            let mut chunk = [0u8; 4096];
            let n = self
                .stream
                .read(&mut chunk)
                .await
                .map_err(|e| MailSendError(format!("SMTP 读取失败: {}", e)))?;
            if n == 0 {
                return Err(MailSendError("SMTP 连接被对端关闭".into()));
            }
            self.buf.extend_from_slice(&chunk[..n]);
            if self.buf.len() > 65536 {
                return Err(MailSendError("SMTP 响应过大".into()));
            }
        }
    }

    /// 读取完整多行响应并校验状态码（xxx- 续行、xxx 空格 结束）
    async fn expect(&mut self, expect: &[u16], stage: &str) -> Result<String, MailSendError> {
        let mut reply = String::new();
        loop {
            let line = self.read_line().await?;
            reply.push_str(&line);
            reply.push_str("\r\n");
            let bytes = line.as_bytes();
            if bytes.len() < 4 || bytes[3] == b'-' {
                if bytes.len() < 4 {
                    return Err(MailSendError(format!("{}：响应格式异常: {}", stage, line)));
                }
                continue;   // 多行续
            }
            let code: u16 = line
                .get(0..3)
                .and_then(|s| s.parse().ok())
                .ok_or_else(|| MailSendError(format!("{}：无法解析响应: {}", stage, line)))?;
            if !expect.contains(&code) {
                return Err(MailSendError(format!("{} 失败（{}）：{}", stage, code, line)));
            }
            return Ok(reply);
        }
    }

    async fn raw(&mut self, line: &str) -> Result<(), MailSendError> {
        self.stream
            .write_all(line.as_bytes())
            .await
            .and_then(|_| self.stream.write_all(b"\r\n"))
            .and_then(|_| self.stream.flush())
            .await
            .map_err(|e| MailSendError(format!("SMTP 写入失败: {}", e)))
    }

    async fn cmd(&mut self, cmd: &str, expect: &[u16], stage: &str) -> Result<String, MailSendError> {
        self.raw(cmd).await?;
        self.expect(expect, stage).await
    }
}

/* ================= TLS ================= */

async fn tls_upgrade(tcp: TcpStream, host: &str) -> Result<tokio_rustls::client::TlsStream<TcpStream>, MailSendError> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let skip = std::env::var("CHATSERVER_SMTP_TLS_SKIP_VERIFY")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    let cfg = if skip {
        // 内网自签场景（显式开启才跳过校验）
        rustls::ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(std::sync::Arc::new(PermissiveVerifier))
            .with_no_client_auth()
    } else {
        rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth()
    };
    let connector = TlsConnector::from(std::sync::Arc::new(cfg));
    let server_name = ServerName::try_from(host.to_string())
        .map_err(|_| MailSendError("SMTP 主机名不是合法 TLS 域名".into()))?;
    connector
        .connect(server_name, tcp)
        .await
        .map_err(|e| MailSendError(format!("TLS 握手失败: {}", e)))
}

/// 仅在 CHATSERVER_SMTP_TLS_SKIP_VERIFY=1 时启用的放行校验器（默认不用）
#[derive(Debug)]
struct PermissiveVerifier;
impl rustls::client::danger::ServerCertVerifier for PermissiveVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        vec![
            rustls::SignatureScheme::RSA_PKCS1_SHA256,
            rustls::SignatureScheme::RSA_PKCS1_SHA384,
            rustls::SignatureScheme::RSA_PKCS1_SHA512,
            rustls::SignatureScheme::ECDSA_NISTP256_SHA256,
            rustls::SignatureScheme::ED25519,
        ]
    }
}

/* ================= 工具 ================= */

fn strip_crlf(s: &str) -> String {
    s.replace(['\r', '\n', '\0'], "")
}

fn validate_addr(addr: &str) -> Result<String, MailSendError> {
    let a = strip_crlf(addr.trim());
    if !a.contains('@') || a.len() > 120 || a.contains(' ') {
        return Err(MailSendError(format!("收件人地址不合法: {}", a)));
    }
    Ok(a)
}

fn encode_header_word(s: &str) -> String {
    let s = strip_crlf(s);
    if s.is_ascii() {
        return s;
    }
    format!("=?UTF-8?B?{}?=", base64::engine::general_purpose::STANDARD.encode(s.as_bytes()))
}

fn hex_random(n: usize) -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    (0..n).map(|_| format!("{:02x}", rng.gen::<u8>())).collect::<Vec<_>>().join("")
}

fn chunk_b64(s: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(s.as_bytes());
    let mut out = String::new();
    let bytes = b64.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let end = (i + 76).min(bytes.len());
        out.push_str(std::str::from_utf8(&bytes[i..end]).unwrap());
        out.push_str("\r\n");
        i = end;
    }
    out
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for c in html.chars() {
        match c {
            '<' => depth += 1,
            '>' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

fn http_date() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let secs_of_day = ((now % 86400) + 86400) % 86400;
    let days_since_epoch = (now - secs_of_day) / 86400;
    let wd = days[(days_since_epoch.rem_euclid(7) as usize + 4) % 7];
    let (y, mo, d) = civil_from_days(days_since_epoch);
    format!("{}, {:02} {} {} {:02}:{:02}:{:02} +0000", wd, d, months[(mo - 1) as usize], y, secs_of_day / 3600, (secs_of_day % 3600) / 60, secs_of_day % 60)
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let mut y = 1970i64;
    let mut remaining = days;
    loop {
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let len = if leap { 366 } else { 365 };
        if remaining < len { break; }
        remaining -= len;
        y += 1;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let months_len = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut mo = 1i64;
    for len in months_len {
        if remaining < len { break; }
        remaining -= len;
        mo += 1;
    }
    (y, mo, remaining + 1)
}
