<?php
/**
 * API 模块：站点公开设置（无需登录）
 *
 * GET /api/site → {site_name, site_icon, rewrite}
 * 前端也可直接使用页面注入的 window.SITE
 */

if (!defined('APP_BOOT')) exit;

json_ok([
    'site_name' => get_setting('site_name', 'PHP Chat'),
    'site_icon' => get_setting('site_icon', ''),
    'site_icon_url' => get_setting('site_icon') !== '' ? get_setting('site_icon') : '/assets/img/logo.svg',
    'rewrite' => get_setting('rewrite_enabled', '1') === '1',
]);
