<?php
declare(strict_types=1);

/**
 * 统一 JSON 响应封装。
 * 结构：{"code": 业务码, "message": "描述", "data": {...}}
 * code = 0 成功；非 0 业务错误（错误码表见 docs/API.md）。
 */
final class Response
{
    public static function json(int $httpStatus, int $code, string $message, mixed $data = null): never
    {
        http_response_code($httpStatus);
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        echo json_encode(
            ['code' => $code, 'message' => $message, 'data' => $data],
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
        );
        exit;
    }

    public static function ok(mixed $data = null, string $message = 'ok'): never
    {
        self::json(200, 0, $message, $data);
    }

    public static function fail(int $httpStatus, int $code, string $message, mixed $data = null): never
    {
        self::json($httpStatus, $code, $message, $data);
    }
}
