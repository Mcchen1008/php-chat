<?php
declare(strict_types=1);

/**
 * 操作日志（op_logs 表）：记录配置变更、密码重置等管理动作，方便排查。
 *
 * 约定：
 *  - action 动作标识（settings.update / admin.reset_password / account.change_password /
 *    recover.reset / recover.attempt / admin.invite.create 等）；
 *  - target 目标（设置键列表 / 账号 userid）；
 *  - detail 详情文本（如 "msg.recall_window: 120→60"）；
 *  - 写入失败不中断业务（吞异常写 error_log），日志是尽力而为的审计记录。
 */
final class OpLog
{
    /** 记录一条操作日志（ip 自动取 REMOTE_ADDR；CLI/无来源时为空串） */
    public static function write(
        string $action,
        string $target = '',
        string $detail = '',
        ?int $actorId = null,
        string $actorName = ''
    ): void {
        try {
            $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '');
            $stmt = Db::pdo()->prepare(
                'INSERT INTO op_logs (actor_id, actor_name, action, target, detail, ip)
                 VALUES (?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([
                $actorId,
                mb_substr($actorName, 0, 50),
                mb_substr($action, 0, 50),
                mb_substr($target, 0, 120),
                mb_substr($detail, 0, 2000),
                substr($ip, 0, 45),
            ]);
        } catch (Throwable $e) {
            error_log('[oplog] write failed: ' . $e->getMessage());
        }
    }

    /** 管理后台日志列表（按 id 倒序，支持 action 过滤与 before_id 游标分页） */
    public static function list(string $action = '', int $beforeId = 0, int $limit = 100): array
    {
        $sql = 'SELECT id, actor_id, actor_name, action, target, detail, ip, created_at FROM op_logs';
        $where = [];
        $params = [];
        if ($action !== '') {
            $where[] = 'action = ?';
            $params[] = $action;
        }
        if ($beforeId > 0) {
            $where[] = 'id < ?';
            $params[] = $beforeId;
        }
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY id DESC LIMIT ' . max(1, min(200, $limit));
        $stmt = Db::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }
}
