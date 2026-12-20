# =============================================================
# IM Chat 单容器镜像（v1.5）：Nginx + PHP-FPM + chat-server(Rust)
# 多阶段构建：阶段 1 编译 Rust chat-server；阶段 2 组装运行时。
# 对外仅暴露 80（Nginx 统一入口：/ 走 PHP，/ws/ 反代 chat-server）；
# PHP-FPM 与 chat-server 内部端口不对外。数据库用 docker-compose 外置 MySQL。
#
# 构建：docker build -t mcchen1008/php-chat:latest .
# 运行：见 docker-compose.yml（环境变量注入数据库，首次启动自动初始化）
# =============================================================

# ---------- 阶段 1：编译 Rust chat-server ----------
# rust 1.89+：依赖树中 icu 2.x 与 uuid 1.29 分别要求 rustc 1.88/1.89
FROM rust:1.89-slim AS rust-builder
WORKDIR /build
COPY chat-server/Cargo.toml chat-server/Cargo.lock* ./
# 先拷贝清单占位编译缓存依赖（Cargo.lock 可能不存在，容忍失败）
RUN mkdir src && echo "fn main(){}" > src/main.rs && cargo fetch || true
COPY chat-server/src ./src
RUN cargo build --release && strip target/release/chat-server

# ---------- 阶段 2：运行时（PHP-FPM + Nginx + chat-server + supervisord） ----------
FROM php:8.3-fpm-alpine

RUN apk add --no-cache \
    nginx \
    supervisor \
    mysql-client \
    libpng-dev libjpeg-turbo-dev freetype-dev linux-headers \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install -j"$(nproc)" gd pdo_mysql sockets pcntl opcache \
    && apk del libpng-dev libjpeg-turbo-dev freetype-dev linux-headers

WORKDIR /var/www/html
COPY --from=rust-builder /build/target/release/chat-server /usr/local/bin/chat-server
COPY . /var/www/html
RUN rm -rf /var/www/html/chat-server/src /var/www/html/chat-server/target \
    && chown -R www-data:www-data /var/www/html \
    && mkdir -p /var/log/supervisor /var/run

# 部署配置：Nginx 统一入口 / supervisord 进程守护 / entrypoint 自动初始化
COPY deploy/nginx.conf /etc/nginx/http.d/default.conf
COPY deploy/supervisord.conf /etc/supervisor/conf.d/supervisord.conf
COPY deploy/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh \
    && sed -i 's/listen = 9000/listen = 127.0.0.1:9000/' /usr/local/etc/php-fpm.d/www.conf

# PHP 运行参数：放宽上传上限（与后台配置的上限配套）
RUN { \
    echo "post_max_size = 64M"; \
    echo "upload_max_filesize = 64M"; \
    echo "memory_limit = 256M"; \
    echo "opcache.enable = 1"; \
    echo "opcache.validate_timestamps = 0"; \
  } > /usr/local/etc/php/conf.d/imchat.ini

EXPOSE 80

# 日志全部打到 stdout/stderr（supervisord 重定向），避免假活与日志丢失
ENTRYPOINT ["/entrypoint.sh"]
CMD ["/usr/bin/supervisord", "-n", "-c", "/etc/supervisor/conf.d/supervisord.conf"]
