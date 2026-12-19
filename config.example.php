<?php
/**
 * 配置文件模板
 * install.php 安装时会根据你填写的数据库信息自动生成正式的 config.php
 * 手动部署时可复制本文件为 config.php 并填写真实值
 */
return [
    'db' => [
        'host'    => '127.0.0.1',
        'port'    => 3306,
        'name'    => 'php_chat',
        'user'    => 'root',
        'pass'    => '',
        'charset' => 'utf8mb4',
    ],
];
