<?php
declare(strict_types=1);

/**
 * 消息发布器接口 —— 消息队列（MQ）扩展点。
 *
 * 第一阶段未接入消息队列：消息只落库，前端通过“刷新按钮 + after_id 增量拉取”获取新消息。
 * 未来接入 RabbitMQ / Kafka / Redis Stream 等任意队列时：
 *   1. 新增实现类实现本接口（发布“新消息”事件，供推送网关消费）；
 *   2. 在 config.php 将 queue.driver 改为对应驱动名；
 *   3. 在 src/Messaging/PublisherFactory.php 注册该实现。
 * 业务代码（MessageRepository / api.php / 前端）无需改动。
 * 详细接入方案见 docs/QUEUE-EXTENSION.md。
 */
interface MessagePublisherInterface
{
    /**
     * 发布一条新消息事件。
     * 约定：实现方需自行兜底（重试 / outbox 表记录），失败不得抛异常中断消息落库主流程。
     *
     * @param array $message MessageRepository::getById() 返回的完整消息行
     */
    public function publish(array $message): void;
}
