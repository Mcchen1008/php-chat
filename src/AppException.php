<?php
declare(strict_types=1);

/**
 * 业务异常：携带 HTTP 状态码与业务码，由 api.php / install.php 统一捕获并转为 JSON。
 */
class AppException extends RuntimeException
{
    public function __construct(
        public readonly int $httpStatus,
        public readonly int $bizCode,
        string $message
    ) {
        parent::__construct($message);
    }

    // ---------- 便捷工厂 ----------

    public static function param(string $message = '参数不合法'): self
    {
        return new self(400, 40000, $message);
    }

    public static function validation(string $message): self
    {
        return new self(400, 40010, $message);
    }

    public static function unauthorized(string $message = '未登录或登录已过期'): self
    {
        return new self(401, 40100, $message);
    }

    public static function badCredentials(): self
    {
        return new self(401, 40110, '用户名或密码错误');
    }

    public static function forbidden(string $message = '无权访问'): self
    {
        return new self(403, 40300, $message);
    }

    public static function banned(): self
    {
        return new self(403, 40310, '账号已被封禁，如有疑问请联系管理员');
    }

    public static function peerBanned(): self
    {
        return new self(403, 40320, '对方账号已被封禁，暂时无法操作');
    }

    public static function notFound(string $message = '资源不存在'): self
    {
        return new self(404, 40400, $message);
    }

    public static function userNotFound(): self
    {
        return new self(404, 40410, '目标用户不存在');
    }

    public static function conflict(string $message): self
    {
        return new self(409, 40900, $message);
    }

    public static function alreadyFriends(): self
    {
        return new self(409, 40910, '你们已经是好友了');
    }

    public static function requestExists(): self
    {
        return new self(409, 40920, '已发送过好友邀请，请等待对方处理');
    }

    public static function notFriends(): self
    {
        return new self(409, 40930, '对方不是你的好友，无法发送消息');
    }

    public static function server(string $message = '服务器内部错误'): self
    {
        return new self(500, 50000, $message);
    }

    public static function notInstalled(): self
    {
        return new self(503, 50300, '系统尚未安装，请先访问 install.php 完成安装');
    }
}
