<?php
/**
 * 全局引导：统一加载核心类并设置运行环境。
 * 所有入口（index.php / api.php / install.php）第一步都会 include 本文件。
 */
declare(strict_types=1);

error_reporting(E_ALL);
ini_set('display_errors', '0');   // 错误进日志而非响应体，避免污染 JSON/HTML
ini_set('log_errors', '1');

date_default_timezone_set('Asia/Shanghai');

require_once __DIR__ . '/Config.php';
require_once __DIR__ . '/Db.php';
require_once __DIR__ . '/Response.php';
require_once __DIR__ . '/AppException.php';
require_once __DIR__ . '/Validator.php';
require_once __DIR__ . '/Auth.php';
require_once __DIR__ . '/Install.php';
require_once __DIR__ . '/OpLog.php';
require_once __DIR__ . '/Messaging/MessagePublisherInterface.php';
require_once __DIR__ . '/Messaging/NullPublisher.php';
require_once __DIR__ . '/Messaging/PublisherFactory.php';
require_once __DIR__ . '/UserRepository.php';
require_once __DIR__ . '/FriendRepository.php';
require_once __DIR__ . '/MessageRepository.php';
require_once __DIR__ . '/SettingRepository.php';
require_once __DIR__ . '/GroupRepository.php';
require_once __DIR__ . '/GroupMessageRepository.php';
require_once __DIR__ . '/InviteRepository.php';
require_once __DIR__ . '/Uploader.php';
require_once __DIR__ . '/Mail/SmtpClient.php';
require_once __DIR__ . '/Mail/MailManager.php';
require_once __DIR__ . '/Mail/EmailVerification.php';
