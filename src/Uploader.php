<?php
declare(strict_types=1);

/**
 * 消息附件上传（v1.4）：校验 → 分桶存储 → 缩略图 → 落库。
 *
 * 安全设计（对应 P0 验收口径）：
 *  - 专用数据目录 uploads/data/，按 用户ID/年-月 分桶，文件名随机化并保留扩展名，防路径穿越；
 *  - 扩展名白名单（后台可配）+ 危险扩展硬编码禁传（.php/.phtml/.phar 等一律拒绝）；
 *  - MIME 服务端探测（不信任客户端），图片再做 getimagesize 二次校验；
 *  - 大小上限后台可配（upload.max_size_mb）；
 *  - .js 可传但绝不执行：上传目录关闭脚本解析（.htaccess + router 拦截），
 *    预览/下载全部走鉴权接口并强制 CSP sandbox / 纯文本输出。
 */
final class Uploader
{
    /** 危险扩展名硬编码禁传（不受白名单影响；含可执行脚本/服务端模板/配置） */
    private const DENY_EXTS = [
        'php', 'php3', 'php4', 'php5', 'php7', 'php8', 'phtml', 'pht', 'phar',
        'jsp', 'jspx', 'asp', 'aspx', 'ashx', 'ascx', 'cer', 'cdx',
        'exe', 'dll', 'so', 'bat', 'cmd', 'com', 'scr', 'msi', 'sh',
        'cgi', 'pl', 'py', 'rb', 'htaccess', 'htpasswd', 'ini', 'env',
    ];

    /** 图片扩展名（生成缩略图 + getimagesize 二次校验） */
    private const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp'];

    /** 纯文本预览扩展名（预览强制 text/plain 输出，不执行） */
    public const TEXT_EXTS = ['txt', 'md', 'csv', 'json', 'js', 'css', 'log', 'xml', 'yml', 'yaml'];

    /** 数据目录根（站点/uploads/data） */
    public static function dataDir(): string
    {
        return Config::baseDir() . '/uploads/data';
    }

    /** 上传是否开启 */
    public static function enabled(): bool
    {
        return SettingRepository::flag('upload.enabled');
    }

    /** 扩展名白名单（后台配置，逗号分隔） */
    public static function whitelist(): array
    {
        $raw = SettingRepository::get('upload.ext_whitelist');
        $list = array_values(array_filter(array_map('trim', explode(',', strtolower($raw)))));
        return $list;
    }

    /**
     * 校验并保存上传文件（multipart 的 $_FILES['file']）。
     * @return array 附件行（attachments 表字段）
     */
    public static function store(array $file, int $userId): array
    {
        if (!self::enabled()) {
            throw AppException::forbidden('管理员已关闭文件上传');
        }
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            throw AppException::validation('文件上传失败（错误码 ' . (int)($file['error'] ?? -1) . '）');
        }
        if (!is_uploaded_file((string)$file['tmp_name'])) {
            throw AppException::validation('无效的上传');
        }

        // 大小上限（后台配置）
        $maxBytes = max(1, SettingRepository::int('upload.max_size_mb')) * 1024 * 1024;
        $size = (int)$file['size'];
        if ($size <= 0) {
            throw AppException::validation('不能上传空文件');
        }
        if ($size > $maxBytes) {
            throw AppException::validation(sprintf('文件超过大小上限（%d MB）', SettingRepository::int('upload.max_size_mb')));
        }

        // 原始文件名（仅用于展示与扩展名提取；不含路径成分，防穿越）
        $origName = basename(str_replace('\\', '/', (string)$file['name']));
        if ($origName === '' || $origName === '.' || $origName === '..') {
            throw AppException::validation('文件名不合法');
        }
        $ext = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
        if ($ext === '' || strlen($ext) > 12 || !preg_match('/^[a-z0-9]+$/', $ext)) {
            throw AppException::validation('仅支持带常规扩展名的文件');
        }

        // 危险扩展名一律禁传（.php/.phtml/.phar 等不受白名单影响）
        if (in_array($ext, self::DENY_EXTS, true)) {
            throw AppException::validation('该类型文件禁止上传（安全限制）');
        }

        // 白名单校验
        $whitelist = self::whitelist();
        if ($whitelist === [] || !in_array($ext, $whitelist, true)) {
            throw AppException::validation('仅支持以下类型：' . implode(' / ', $whitelist ?: ['（白名单为空）']));
        }
        // .js 受独立开关控制（upload.allow_js，默认允许；关闭后白名单含 js 也拒绝）
        if ($ext === 'js' && !SettingRepository::flag('upload.allow_js')) {
            throw AppException::validation('管理员已关闭 .js 文件上传');
        }

        // MIME 服务端探测（不信任客户端 Content-Type）
        $finfo = new finfo(FILEINFO_MIME_TYPE);
        $mime = (string)$finfo->file((string)$file['tmp_name']);
        if ($mime === '' || $mime === false) {
            throw AppException::validation('无法识别文件类型');
        }
        $isImage = in_array($ext, self::IMAGE_EXTS, true);

        // 图片二次校验：内容必须是真实图片（防伪装扩展名）
        if ($isImage) {
            $info = @getimagesize((string)$file['tmp_name']);
            if ($info === false) {
                throw AppException::validation('文件内容不是有效图片');
            }
            $realMime = (string)($info['mime'] ?? '');
            $allowedImageMime = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
            if (!in_array($realMime, $allowedImageMime, true)) {
                throw AppException::validation('图片类型不受支持');
            }
            $mime = $realMime;   // 以探测结果为准
        }

        // 分桶目录：uploads/data/{用户ID}/{年-月}/，文件名随机保留扩展名（防穿越/防猜测）
        $bucket = $userId . '/' . date('Y-m');
        $dir = self::dataDir() . '/' . $bucket;
        if (!is_dir($dir) && !mkdir($dir, 0775, true)) {
            throw AppException::server('无法创建上传目录，请检查站点目录写权限');
        }
        $storedName = bin2hex(random_bytes(16)) . '.' . $ext;
        $target = $dir . '/' . $storedName;

        if (!move_uploaded_file((string)$file['tmp_name'], $target)) {
            throw AppException::server('保存上传文件失败，请检查目录写权限');
        }
        @chmod($target, 0644);

        // 图片生成缩略图（最长边 320px；失败回退原图展示）
        $thumbName = null;
        if ($isImage) {
            $thumbName = self::makeThumbnail($target, $ext);
        }

        // 落库
        $pdo = Db::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO attachments (user_id, disk_path, orig_name, ext, mime, size, is_image, thumb_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $userId,
            $bucket . '/' . $storedName,
            mb_substr($origName, 0, 255),
            $ext,
            mb_substr($mime, 0, 100),
            $size,
            $isImage ? 1 : 0,
            $thumbName,
        ]);
        return self::getAttachment((int)$pdo->lastInsertId()) ?? [];
    }

    /** 生成缩略图（GD，最长边 320px，JPEG 输出）；失败返回 null（前端回退原图） */
    private static function makeThumbnail(string $path, string $ext): ?string
    {
        if (!function_exists('imagecreatetruecolor')) {
            return null;
        }
        $img = null;
        try {
            $img = match ($ext) {
                'jpg', 'jpeg' => @imagecreatefromjpeg($path),
                'png' => @imagecreatefrompng($path),
                'gif' => @imagecreatefromgif($path),
                'webp' => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($path) : false,
                default => false,
            };
        } catch (Throwable $e) {
            $img = false;
        }
        if (!$img) {
            return null;
        }
        $w = imagesx($img);
        $h = imagesy($img);
        $max = 320;
        if ($w <= $max && $h <= $max) {
            imagedestroy($img);
            return null;   // 小图无需缩略
        }
        $scale = min($max / $w, $max / $h);
        $tw = max(1, (int)round($w * $scale));
        $th = max(1, (int)round($h * $scale));
        $thumb = imagecreatetruecolor($tw, $th);
        // PNG/WebP/GIF 透明背景处理
        imagealphablending($thumb, false);
        imagesavealpha($thumb, true);
        $transparent = imagecolorallocatealpha($thumb, 0, 0, 0, 127);
        imagefilledrectangle($thumb, 0, 0, $tw, $th, $transparent);
        imagecopyresampled($thumb, $img, 0, 0, 0, 0, $tw, $th, $w, $h);
        imagedestroy($img);

        $thumbName = 't-' . basename($path, '.' . $ext) . '.png';
        $ok = imagepng($thumb, dirname($path) . '/' . $thumbName);
        imagedestroy($thumb);
        return $ok ? $thumbName : null;
    }

    /** 附件绝对路径（含防穿越：disk_path 不允许 .. 与绝对路径成分） */
    public static function absPath(array $att, bool $thumb = false): ?string
    {
        $rel = (string)$att['disk_path'];
        if ($rel === '' || str_contains($rel, '..') || str_starts_with($rel, '/')) {
            return null;
        }
        if ($thumb) {
            $t = (string)($att['thumb_name'] ?? '');
            if ($t === '' || str_contains($t, '..') || str_contains($t, '/')) {
                return null;
            }
            $rel = dirname($rel) . '/' . $t;
        }
        $path = self::dataDir() . '/' . $rel;
        return is_file($path) ? $path : null;
    }

    public static function getAttachment(int $id): ?array
    {
        $stmt = Db::pdo()->prepare('SELECT * FROM attachments WHERE id = ? LIMIT 1');
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /**
     * 访问控制：附件仅 可见该消息的人 能访问 ——
     *   上传者本人 / 管理员 / 私聊双方 / 群成员。
     */
    public static function canAccess(array $att, array $me): bool
    {
        $meId = (int)$me['id'];
        if ((int)$att['user_id'] === $meId) {
            return true;   // 上传者
        }
        if (($me['role'] ?? '') === 'admin') {
            return true;   // 管理员（消息审核）
        }
        $attId = (int)$att['id'];
        // 私聊双方
        $stmt = Db::pdo()->prepare(
            'SELECT sender_id, receiver_id FROM messages WHERE attachment_id = ? LIMIT 1'
        );
        $stmt->execute([$attId]);
        $row = $stmt->fetch();
        if ($row && ((int)$row['sender_id'] === $meId || (int)$row['receiver_id'] === $meId)) {
            return true;
        }
        // 群成员
        $stmt = Db::pdo()->prepare(
            'SELECT m.group_id FROM group_messages m
             JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = ?
             WHERE m.attachment_id = ? LIMIT 1'
        );
        $stmt->execute([$meId, $attId]);
        return (bool)$stmt->fetch();
    }

    /** 附件输出给 API 的公共字段（不含服务器路径） */
    public static function toPublic(array $att): array
    {
        return [
            'id'         => (int)$att['id'],
            'name'       => (string)$att['orig_name'],
            'ext'        => (string)$att['ext'],
            'mime'       => (string)$att['mime'],
            'size'       => (int)$att['size'],
            'is_image'   => (int)$att['is_image'],
            'has_thumb'  => !empty($att['thumb_name']),
            'created_at' => (string)$att['created_at'],
        ];
    }
}
