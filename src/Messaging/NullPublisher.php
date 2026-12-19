<?php
declare(strict_types=1);

/**
 * 空发布器：第一阶段默认实现（queue.driver = 'null'），不做任何事。
 * 消息由客户端手动刷新增量拉取；接入消息队列后由真正的发布器替代。
 */
final class NullPublisher implements MessagePublisherInterface
{
    public function publish(array $message): void
    {
        // 预留扩展点：接入 MQ 后替换为真实发布逻辑（见 docs/QUEUE-EXTENSION.md）
    }
}
