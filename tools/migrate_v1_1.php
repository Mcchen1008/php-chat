<?php
/**
 * IM Chat v1.0 → v1.1 自动迁移脚本：用户ID（userid）与用户名（username）分离。
 *
 * 作用（每一步都先检测再执行，幂等可重复运行）：
 *   1. users 表缺少 userid 列时添加；
 *   2. 老用户 userid 回填为原 username（v1.0 username 全局唯一，回填不会冲突）；
 *   3. username 去唯一键 uk_users_username，userid 加唯一键 uk_users_userid 与搜索索引。
 *
 * 说明：MySQL DDL 会隐式提交，无法用事务包裹，因此改为「检测 + 分步执行」保证幂等；
 *       中途失败直接重跑本脚本即可续行。
 *
 * 用法（仅命令行执行，避免被外部访问触发）：
 *   php tools/migrate_v1_1.php
 *
 * 详见 sql/migrate-v1.1-userid.sql 与 docs/API.md 的 v1.1 变更说明。
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("本脚本仅允许在命令行执行：php tools/migrate_v1_1.php\n");
}

require dirname(__DIR__) . '/src/bootstrap.php';

if (!Install::isInstalled()) {
    exit("系统尚未安装，无需迁移。请先访问 install.php 完成全新安装。\n");
}

$pdo = Db::pdo();

/** 列是否存在 */
function columnExists(PDO $pdo, string $table, string $column): bool
{
    $stmt = $pdo->prepare(
        "SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1"
    );
    $stmt->execute([$table, $column]);
    return (bool)$stmt->fetch();
}

/** 索引是否存在 */
function indexExists(PDO $pdo, string $table, string $index): bool
{
    $stmt = $pdo->prepare(
        "SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1"
    );
    $stmt->execute([$table, $index]);
    return (bool)$stmt->fetch();
}

echo "[migrate] 检查升级：用户ID（userid）与用户名（username）分离 ...\n";

// ---------- 1. 加 userid 列 ----------
if (!columnExists($pdo, 'users', 'userid')) {
    $pdo->exec(
        "ALTER TABLE users
         ADD COLUMN userid VARCHAR(32) NOT NULL DEFAULT ''
         COMMENT '用户ID（登录名，唯一不可重复，仅字母/数字/下划线）' AFTER id"
    );
    echo "  - 已添加 userid 列\n";
} else {
    echo "  - userid 列已存在，跳过\n";
}

// ---------- 2. 老用户 userid 回填为原 username ----------
$empty = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE userid = ''")->fetchColumn();
if ($empty > 0) {
    $affected = $pdo->exec("UPDATE users SET userid = username WHERE userid = ''");
    echo "  - 已回填 {$affected} 个用户的登录ID（沿用原用户名，登录方式不变）\n";
} else {
    echo "  - 无待回填用户，跳过\n";
}

// ---------- 3. 约束调整 ----------
if (indexExists($pdo, 'users', 'uk_users_username')) {
    $pdo->exec('ALTER TABLE users DROP INDEX uk_users_username');
    echo "  - 已移除 username 唯一键（展示名可重复）\n";
}
if (!indexExists($pdo, 'users', 'uk_users_userid')) {
    $pdo->exec('ALTER TABLE users ADD UNIQUE KEY uk_users_userid (userid)');
    echo "  - 已添加 userid 唯一键（登录ID不可重复）\n";
}
if (!indexExists($pdo, 'users', 'idx_users_username')) {
    $pdo->exec('ALTER TABLE users ADD KEY idx_users_username (username)');
    echo "  - 已添加 username 搜索索引\n";
}
// 列注释统一（幂等：重复执行无副作用）
$pdo->exec(
    "ALTER TABLE users
     MODIFY username VARCHAR(50) NOT NULL COMMENT '用户名（公开展示名，可重复）'"
);

// ---------- 4. 校验 ----------
if (!columnExists($pdo, 'users', 'userid')) {
    fwrite(STDERR, "[error] 迁移后校验失败：userid 列不存在\n");
    exit(1);
}
$total = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
$filled = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE userid <> ''")->fetchColumn();

echo "[done] 迁移完成：{$total} 个用户中 {$filled} 个已有登录ID。\n";
echo "       老用户可用原用户名（现 userid）+ 原密码登录；管理后台可点击用户修改登录ID与展示名。\n";
