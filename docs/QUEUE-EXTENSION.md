# 消息队列 / 实时推送 扩展点说明

第一阶段不做消息队列（技术选型未定），但**接口与数据结构均已预留扩展点**。本文说明：预留了什么、为什么这样设计、选型确定后如何接入。

## 一、当前消息获取链路（第一阶段）

```
发送方 ──POST /messages──▶ api.php ──▶ messages 表落库 ──▶ 返回完整消息行
接收方 ──点击「刷新」按钮──▶ GET /messages?after_id={已加载最大id} ──▶ 只拉增量 ──▶ 渲染
```

- 发送响应即完整消息，前端**立即追加**，不依赖刷新；
- 刷新按钮使用 `after_id` 增量拉取，天然可复用为推送失败时的**离线补偿**通道；
- 前端按消息 `id` 去重，重复拉取不会出现重复气泡。

## 二、数据结构预留的扩展点（messages 表）

| 字段/索引 | 设计 | 队列/推送时代的用途 |
| --- | --- | --- |
| `id BIGINT AUTO_INCREMENT` | 主键自增 | **全局有序游标**：增量拉取（after_id）、推送位点（消费端记录已推送到的 max_id）、多端同步 |
| `created_at DATETIME(3)` | 毫秒精度 | 精确排序与审计；同毫秒内仍由 id 保证顺序 |
| `status TINYINT DEFAULT 0` | 0 正常（当前全部为 0） | **outbox 状态机**：0=仅落库 / 1=待推送 / 2=已推送。worker 扫描 status=1 的行投递 MQ，成功后置 2 |
| `client_msg_id VARCHAR(64) UNIQUE` | 客户端幂等键（API 已支持） | 断线重发去重；MQ 生产端幂等（同一 client_msg_id 重试不会产生两条消息） |
| `is_read TINYINT` | 已读状态（已启用：未读数/已读回执） | 推送已读事件、多端已读同步 |
| `idx_msg_pair (sender_id, receiver_id, id)` | 会话+游标复合索引 | worker 按会话扫描、按 id 范围拉取都走索引 |

其他表：

- `friend_requests.updated_at ON UPDATE CURRENT_TIMESTAMP`：请求状态变化可被增量同步任务感知（审计/同步扩展点）。
- **v1.2 群聊沿用同一套扩展点**：`group_messages` 表与 `messages` 完全对齐 —— 自增 id 游标（`group_messages?after_id=` 增量拉取）、`status` outbox 状态机、`client_msg_id` 唯一幂等键、毫秒精度时间；`PublisherFactory` 发布器对单聊与群消息同样生效（群消息行含 `group_id`，消费端可按群扇出）。群已读使用 `group_members.last_read_id` 游标（每人一个整数），未来推送已读事件只需广播该游标变化。
- 若未来引入多端设备，可平行新增 `mq_outbox`、`user_devices` 等表，现有表不受影响。

## 三、后端接口层预留的扩展点

1. **`MessagePublisherInterface`（src/Messaging/）**：发布器抽象。

```php
interface MessagePublisherInterface {
    public function publish(array $message): void;
}
```

   `MessageRepository::create()` 在消息落库后调用 `PublisherFactory::create()->publish($row)`。
   当前 `queue.driver = 'null'`，装配的是 `NullPublisher`（空操作）——**业务代码已经走到了这个扩展点，接入时零改动**。

2. **`PublisherFactory`**：按 `config.php` 的 `queue.driver` 装配实现，新驱动只需在 `match()` 中注册一行。

3. **配置位**：`config.php` 已有：

```php
'queue' => [
    'driver' => 'null',   // 接入时改为 rabbitmq / kafka / redis_stream ...
],
```

4. **增量拉取接口**：`GET messages&after_id=` 与推送并存，作为 WebSocket/SSE 断线重连后的补偿拉取通道（消息 id 全局有序，可靠不重不漏）。

## 四、前端预留的扩展点

- 所有消息渲染收敛在 `appendMessage()`（按 id 去重）与 `renderMessagesArea()`，推送到达时直接调用 `appendMessage(msg)` 即可复用；
- `refresh()`（手动刷新）保留为断线补偿，不需要删除；
- `genClientId()` 已在发送时生成 `client_msg_id` 并随请求提交，重发幂等即刻可用。

## 五、选型确定后的接入步骤（示例流程）

无论选 RabbitMQ、Kafka 还是 Redis Stream，接入模式一致（outbox + 发布器）：

```
1. 新建 src/Messaging/RabbitMqPublisher.php（示例）：

   final class RabbitMqPublisher implements MessagePublisherInterface {
       public function publish(array $message): void {
           try {
               // 连接池/信道自管；body = json_encode($message)
               // exchange: imchat.messages；routing key: message.created
               // 失败：重试或记录到 mq_outbox 表等待补偿，绝不抛异常中断落库主流程
           } catch (Throwable $e) {
               error_log('[mq] publish failed: ' . $e->getMessage());
           }
       }
   }

2. config.php：
   'queue' => ['driver' => 'rabbitmq', 'rabbitmq' => ['host' => '...', ...]]

3. PublisherFactory::create() 注册：
   'rabbitmq' => new RabbitMqPublisher(Config::get('queue.rabbitmq')),

4. 消费端（常驻 worker，可选）：
   - 订阅 message.created → 通过 WebSocket/SSE 推给在线接收者；
   - 推送成功后将 messages.status 1→2（配合 after_id 补偿，status 甚至可以不启用，
     直接以「前端收到即追加」+ 断线 after_id 重拉实现最终一致）。

5. 前端：在 app.js 增加 WS 订阅（新消息到达 → appendMessage），手动刷新按钮保留为兜底。
```

### 推荐的可靠投递形态（outbox 模式，可选增强）

```
事务内：INSERT messages(status=1)  ──▶  worker 轮询 status=1 ──▶ 发布到 MQ ──▶ 置 status=2
```

由于消息落库与状态写入同表同事务，**不会出现“消息存了但队列丢了”**；MQ 与表通过 id 游标对账。
当前表结构完全支持此模式，无需迁移。

### 常见选型对照（不影响接口设计）

| 队列 | 适合场景 | 接入成本 |
| --- | --- | --- |
| Redis Stream | 中小规模、轻量、已有 Redis | 最低（phpredis 即可） |
| RabbitMQ | 路由/重试/死信需求多 | 中（php-amqplib） |
| Kafka | 高吞吐、需回放、多消费组 | 中高（rdkafka 扩展） |

## 六、验收清单（接入完成后）

- [ ] 发送消息：落库成功且 publish 被调用（NullPublisher → 真实发布器）
- [ ] 同一 client_msg_id 重发：仍只产生一条消息（幂等）
- [ ] 接收端在线：推送到达 < 1s；离线：下次打开/重连 after_id 补偿拉全
- [ ] MQ 故障：消息不丢（outbox/重试兜底），接口不报错
- [ ] 手动刷新按钮与推送并存，无重复气泡（id 去重）
