# 更新日志

记录框架与组件的重要版本变化，最新版本在最前。升级时需要处理的破坏性变更详见[版本迁移指南](/advanced/migration)。

## v1.8.1

**框架 cherry v1.8.1**

- **nats 发现服务重构（行为/协议变化）**
  - server 改为单个 run loop 处理订阅 inbox 与本地超时 ticker，成员变更批量合并后广播**全量成员表快照**
  - 快照带 `server_epoch` 与 `revision` 头（每个 epoch 从 1 递增），client 丢弃旧/重复版本
  - 动作改为 client→server `register` / `heartbeat` / `update` / `unregister`，server→client `snapshot` / `kick` / `server_offline`；移除旧的 `add` / `update` / `remove` / `register_reply` / `register_required` / `check_timeout`
  - client 请求带 `instance_id`：同 nodeID 新实例注册会 kick 旧实例；被踢 client 停止心跳、清空成员表并关闭 discovery 与 cluster 的 NATS 连接（进程不退出）
  - server 优雅下线广播 `server_offline`；server 重启后 client 在 3×心跳间隔宽限期内保留旧成员表
- 集群组件新增 `Close()` 方法，`OnStop()` 调用它关闭发布/订阅两个 NATS 连接
- `extend/string` 新增与修复：
  - 新增 `ToUint64` / `ToUint64D`、`ToUint32` / `ToUint32D`、`ToBool` / `ToBoolD`、`ToFloat32` / `ToFloat32D`、`ToFloat64` / `ToFloat64D`
  - `ToString` 支持 `int8` / `int16` / `uint8` / `uint16` / `float32` / `float64` / `bool`，无符号整数改用 `FormatUint` 修复溢出
  - `SplitIndex` 负数 index 返回 `false`
- 依赖升级：`gorilla/websocket v1.5.3`、`klauspost/compress v1.20.2`
- README / 架构图重写，`_docs/lifecycle.md`、`net/discovery/README.md` 同步更新

**组件 components v1.8.1**

- cron / data-config / etcd / gin / gops / gorm / mongo 七个模块依赖升级到 cherry v1.8.1（`go mod tidy` 对齐间接依赖），无公开 API 变化

## v1.8.0

- **Go 版本要求提升到 1.26**（`go.mod` 声明 `go 1.26.0`）
- **Application 组件生命周期与编排重构（破坏性）**
  - `IComponent` 拆分为 `IComponent` + `IComponentHandler`；`Component` 基类改名 `ComponentBase`
  - `Set(app)` 改为 `SetApp(app)`；新增 `OnRunning()` 生命周期钩子
  - `AppBuilder` 匿名嵌入 `Application` 值，负责编排 `startupComponents` / `shutdownComponents`（`cluster → discovery → 自定义 → actor → connectors`，关闭逆序）
  - `Register` / `Remove` / `OnStartup` / `OnShutdown` / `AddActors` / `Set*` 仅在 `Startup()` 前有效；组件重名直接 panic
  - `Find()` / `All()` / `Remove()` 仅面向自定义组件；前端 `netParser.Load()` 无参并通过 `OnStartup` 回调执行
- 前端连接器生命周期优化（连接器 `OnRunning` 开始监听，`OnStop` 停止）
- 消息编解码重构：新增 `facade.IMessageCodec` 与 `net/message/codec`（默认 `ProtobufCodec`），集群组件可用 `SetMessageCodec` 替换
- Actor / Cluster 统一错误与返回码模型：`ICluster.RequestRemote` 返回 `([]byte, error)`；Actor `Call*` 返回 `int32` 状态码；新增 `IActorInvokeError` 与类型化错误
- 移除 `RpcAddress`（`Member.Address` / `Node.RpcAddress` / profile `rpc_address`）
- 组件模块同步：结构体嵌入 `ComponentBase`、Go 1.26、etcd 移除成员地址字段改为 settings 存储、data-config 补充空参数错误上下文

## v1.7.x

- **v1.7.3**：Actor 通信增强（快速失败与状态码返回）；报文最大长度限制与 `Codec`（`SetReadMaxPacketSize` / `SetWriteMaxPacketSize`）
- **v1.7.2**：Actor 内核与选项重构（`WithCallTimeout` / `WithArrivalTimeout` / `WithExecutionTimeout` / `WithTimerTick` / `WithTimerHint`）；移除 `Message` 对象池与 `Recycle()`
- **v1.7.1**：pomelo 网关改为 `Gate` + 每连接 Agent Actor（`NewGate`、`AgentActor`、`Gate.Command()`）
- **v1.7.0**：网关 agent 默认每连接绑定一个 Actor；Agent 创建逻辑优化

## 版本对照

| 框架 cherry | 组件 components（各模块 tag） | Go |
|-------------|-------------------------------|----|
| v1.8.1 | `<module>/v1.8.1` | 1.26 |
| v1.8.0 | `<module>/v1.8.0` | 1.26 |
| v1.7.3 | — | 1.24 |
| v1.6.8 | v1.5.0 | 1.24 |
