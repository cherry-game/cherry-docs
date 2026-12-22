# 关于 Cherry

Cherry 是一款用 Go 语言实现的游戏服务端框架，具有高性能、可伸缩、分布式的特点。它帮你省去搭建业务框架的工作——不用重复造轮子，把精力放在游戏逻辑本身。

框架基于 **NATS** 进行消息分发，依托 **Goroutine** 的优势实现 **Actor 模型**，按业务需要可以构建成千上万个 Actor 实例，方便玩家与玩家之间、模块与模块之间通信。

## 核心思路

| 概念 | 说明 |
|------|------|
| [Actor 模型](/core/actor-model) | 每个 Actor 独占一个 goroutine 串行处理消息，Actor 内部状态无需加锁 |
| [组件管理](/core/component) | 用组件组合功能，框架统一管理生命周期，按需注册 |
| [组件与 Actor 生命周期](/core/lifecycle) | 启动/关闭时序、钩子执行顺序、运行时契约与速查 |
| [通信 & 集群](/core/cluster) | 节点间基于 NATS 通信，支持本地配置 / NATS 主从 / etcd 三种发现方式 |
| [连接器](/core/connector) | 组件化的网络连接器，自带 TCP、WebSocket |
| [网络数据包](/core/net-packet) | 内置 Pomelo 与 Simple 两种协议，序列化支持 JSON / Protobuf |
| [Profile 配置](/core/profile) | 一份 JSON 配置管理所有参数，支持多环境与文件拆分 |
| [扩展包](/advanced/extend) | 21 个工具包：时间轮、Snowflake、压缩、加密、集合、限流等 |

> **核心原则**：组件（Component）管「存在与生命周期」，Actor 管「运行期行为与状态」。

## 新手引导

第一次接触 Cherry，可以按以下步骤从零跑通一个服务：

1. **准备环境**：安装 Go 1.26+，确认 `go version` 正常；集群模式需要 NATS（默认 `4222` 端口）；推荐 `go env -w GOPROXY=https://goproxy.cn,direct`
2. **规划节点**：在 profile 的 `node` 下为每种节点类型配置实例列表，每个实例必须有全局唯一的 `node_id`；`address` 用于前端节点对外地址
3. **编写组件**：嵌入 `cfacade.ComponentBase`，实现 `Name()` 与需要的生命周期钩子，用 `app.Register(&MyComponent{})` 注册（组件名必须全局唯一）
4. **编写 Actor**：嵌入 `cactor.Base`，实现 `AliasID()` 与 `OnInit()`，用 `app.AddActors(&MyActor{})` 在启动时创建，或在组件/Actor 中通过 `ActorSystem().CreateActor(...)` 动态创建
5. **接入前端（可选）**：创建 `pomelo.NewGate(app)` 或 `simple.NewActor(app, agentActorID)`，添加 `connector.NewWS(...)` / `connector.NewTCP(...)`，调用 `app.SetNetParser(...)`
6. **启动与调试**：`app.Startup()` 按固定顺序初始化组件、创建 Actor、开始监听端口；退出时观察优雅停机顺序
7. **参考示例**：先跑 [单节点聊天室](/examples/demo-chat)，再看[多节点集群](/examples/demo-cluster)与[接入数据库](/examples/demo-gorm)

## 两个模式

```go
// 单机模式：单进程开发调试，不需要任何外部服务
app := cherry.Configure(path, "room-1", true, cherry.Standalone)

// 集群模式：多进程多节点，需要 NATS
app := cherry.Configure(path, "game-1", false, cherry.Cluster)
```

单机模式适合开发期；集群模式下框架会自动注册集群组件与发现服务组件，节点之间通过 NATS 互相通信、互相发现，服务可以横向扩展。

## 环境要求

| 依赖 | 版本 | 何时需要 |
|------|------|---------|
| Go | >= 1.26 | 必需 |
| NATS | >= 2.0 | 集群模式、`demo_cluster`、`test_discovery` |
| MySQL | — | 使用 [gorm 组件](/core/gorm) 时 |
| Redis | — | [data-config](/core/data-config) 用 Redis 做数据源时 |
| MongoDB | — | 使用 [mongo 组件](/core/mongo) 时 |
| etcd | v3 | 使用 [etcd 组件](/core/etcd) 做发现服务时 |

## 版本

当前框架版本 **v1.8.1**，组件版本 **v1.8.1**（各组件模块独立打 tag，如 `cron/v1.8.1`，目前全部为 v1.8.1）。

## 下一步

- 先看整体结构：[架构总览](/guides/architecture)
- 新项目从零开始：[编写一个 Cherry 服务器](/guides/code-cherry)
- 先跑起来看效果：[单节点聊天室](/examples/demo-chat)
- 了解完整项目结构：[多节点集群](/examples/demo-cluster)
- 从旧版本升级：[版本迁移指南](/advanced/migration)

## 相关仓库

| 仓库 | 说明 |
|------|------|
| [cherry](https://github.com/cherry-game/cherry) | 框架核心 |
| [components](https://github.com/cherry-game/components) | 官方组件（cron / gin / gorm / mongo / gops / etcd / data-config） |
| [examples](https://github.com/cherry-game/examples) | 示例与测试工程 |
| [cherry-docs](https://github.com/cherry-game/cherry-docs) | 本站文档源码 |

::: tip 模块路径
组件已从主仓库迁出，import 路径为 `github.com/cherry-game/components/<组件名>`，**没有** `cherry/` 这一段。旧路径 `github.com/cherry-game/cherry/components/...` 已废弃。
:::
