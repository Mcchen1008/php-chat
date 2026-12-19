<?php
declare(strict_types=1);

/**
 * 发布器工厂：按 config.php 的 queue.driver 装配 MessagePublisherInterface 实现。
 * 技术选型未定时保持默认 'null'；选型确定后在此注册驱动即可完成接入。
 */
final class PublisherFactory
{
    public static function create(): MessagePublisherInterface
    {
        $driver = (string)(Config::get('queue.driver', 'null') ?: 'null');

        return match ($driver) {
            // 扩展点：选型确定后在此注册，例如
            //   'rabbitmq'     => new RabbitMqPublisher(Config::get('queue.rabbitmq')),
            //   'kafka'        => new KafkaPublisher(Config::get('queue.kafka')),
            //   'redis_stream' => new RedisStreamPublisher(Config::get('queue.redis')),
            default => new NullPublisher(),
        };
    }
}
