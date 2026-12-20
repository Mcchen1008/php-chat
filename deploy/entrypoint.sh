#!/bin/sh
# =============================================================
# IM Chat 单容器 entrypoint（v1.5）
#  1. 等待数据库就绪（compose 的 MySQL 服务）
#  2. 环境变量注入且未安装 → 自动初始化（建库表 / 写 config.php / 管理员 / install.lock）
#  3. 用户删除了 chat-server/ → 裁掉 supervisord 的 chat-server program（WS 降级轮询）
#  4. 交给 supervisord 拉起全部进程
# =============================================================
set -u

APP=/var/www/html
cd "$APP"

# ---------- 1. 等待数据库 ----------
if [ "${IMCHAT_DB_HOST:-}" != "" ]; then
  echo "[entrypoint] waiting for MySQL at ${IMCHAT_DB_HOST}:${IMCHAT_DB_PORT:-3306} ..."
  i=0
  while [ $i -lt 60 ]; do
    if mysql -h "${IMCHAT_DB_HOST}" -P "${IMCHAT_DB_PORT:-3306}" \
         -u "${IMCHAT_DB_USER}" -p"${IMCHAT_DB_PASS}" -e 'SELECT 1' >/dev/null 2>&1; then
      echo "[entrypoint] MySQL is up"
      break
    fi
    i=$((i + 1))
    sleep 1
  done
  if [ $i -ge 60 ]; then
    echo "[entrypoint] MySQL not reachable after 60s, starting without auto-install" >&2
  fi

  # ---------- 2. 自动初始化（未安装且环境变量齐全时；已安装则脚本内部直接跳过） ----------
  if [ ! -f "$APP/install.lock" ]; then
    echo "[entrypoint] auto install (env injected) ..."
    php tools/auto_install.php || echo "[entrypoint] auto-install failed, wizard remains available" >&2
  fi
fi

# ---------- 3. chat-server 可选：目录不存在则裁掉 program ----------
if [ ! -x /usr/local/bin/chat-server ]; then
  echo "[entrypoint] chat-server binary missing, disabling chat-server program (WS falls back to polling)"
  sed -i '/^\[program:chat-server\]/,$d' /etc/supervisor/conf.d/supervisord.conf
fi

# ---------- 4. 启动服务 ----------
exec "$@"
