# 更新日志

记录框架与组件的重要版本变化，最新版本在最前。升级时需要处理的破坏性变更详见[版本迁移指南](/advanced/migration)。

## v1.8.2

**框架 cherry v1.8.2**

- **发现服务连接状态事件（接口扩展）**
  - `IDiscovery` 新增 `OnConnect` / `OnDisconnect` / `OnReconnect` 三个监听注册方法，回调入参为 `IApplication`（`ConnectListener` / `DisconnectListener` / `ReconnectListener`），不携带断开原因
  - 与具体后端无关的三态状态机 `never-connected → connected → disconnected`：只在状态真正变化时触发一次，首次 `OnConnect` 只触发一次、恢复触发 `OnReconnect`、重复上报去重；启动阶段未连上不触发 `OnDisconnect`，组件 `OnStop` 主动关闭也不触发断开事件
  - 首次 `OnConnect` 在应用进入运行阶段后触发，业务应在组件 `Init` / `OnAfterInit` 中注册监听；不提供状态查询接口与注册时状态回放
  - `default` 模式加载完成即视为已连接；`nats` server 以 NATS 连接为准；`nats` client 以注册成功（快照包含自己）为准，NATS 断开 / `server_offline` 视为断开，被踢（`kick`）视为终态断开
  - `ComponentDefault` 新增通用连接事件层（`OnConnect` / `OnDisconnect` / `OnReconnect`）及供后端上报的 `NotifyConnected()` / `NotifyDisconnected()`；自定义发现后端直接实现接口时需补这三个方法，嵌入 `ComponentDefault` 自动继承
  - etcd 组件内嵌 `ComponentDefault` 自动具备这三个方法，但当前版本尚未上报连接事实，etcd 模式下回调暂不触发
- **集群组件合并 NATS 连接**
  - `net/cluster` 原来 `publishConnect`（发送 / 请求 / 应答）与 `subscribeConnect`（订阅）两个连接合并为**单个**连接（连接名 `cluster`），`Close()` 只关闭这一个连接
- **nats 连接钩子**
  - `net/nats.Connect` 新增 `OnDisconnect(func(err error))` / `OnReconnect(func())` / `OnClosed(func())` 钩子，必须在 `Connect()` 之前注册；nats 发现服务借此感知 NATS 断开、重连与关闭
- nats 发现服务在 `Init` 中先安装连接钩子再 `Connect()`，避免漏掉早期断开/重连事件；client 以 `registered` 变化驱动连接状态上报

**组件 components v1.8.2**

- cron / data-config / etcd / gin / gops / gorm / mongo 七个模块依赖升级到 cherry v1.8.2（`go mod tidy` 对齐间接依赖），无公开 API 变化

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
| v1.8.2 | `<module>/v1.8.2` | 1.26 |
| v1.8.1 | `<module>/v1.8.1` | 1.26 |
| v1.8.0 | `<module>/v1.8.0` | 1.26 |
| v1.7.3 | — | 1.24 |
| v1.6.8 | v1.5.0 | 1.24 |
