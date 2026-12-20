<?php
/**
 * 配置文件示例。
 *
 * 实际的 config.php 由 install.php 安装向导自动生成（已在 .gitignore 中忽略，勿提交）。
 * 如需手动安装：复制本文件为 config.php 并填写数据库信息，再导入 sql/schema.sql，
 * 并手工创建 install.lock 文件（内容随意，例如 {"installed_at":"..."}）。
 */
return [
    // ---------- 数据库 ----------
    'db' => [
        'host'     => '127.0.0.1',
        'port'     => 3306,
        'database' => 'phpchat',
        'username' => 'phpchat',
        'password' => 'change-me',
        'charset'  => 'utf8mb4',
    ],

    // ---------- 应用 ----------
    'app' => [
        'name'     => 'IM Chat',        // 站点名称
        'timezone' => 'Asia/Shanghai',  // 时区（数据库会话时区固定为 +08:00，保持一致）
        'debug'    => false,            // true 时接口 500 错误会附带异常信息，仅调试用
    ],

    // ---------- 消息队列（扩展点，第一阶段未启用） ----------
    // driver 为 'null' 时不接队列，消息由前端手动刷新拉取。
    // 接入时改为实际驱动名（如 rabbitmq / kafka / redis_stream），
    // 并在 src/Messaging/PublisherFactory.php 中注册对应实现，
    // 实现方式与接入步骤见 docs/QUEUE-EXTENSION.md。
    'queue' => [
        'driver' => 'null',
    ],

    // ---------- 实时推送（v1.4 P0） ----------
    // WebSocket 常驻服务（tools/ws_server.php）监听端口；开关与轮询间隔
    // 存于系统设置（后台「功能配置 → 实时推送」），此处仅配置端口。
    'realtime' => [
        'port' => 8081,
    ],
];
