# 关于 Cherry

Cherry 是一款用 Go 语言实现的游戏服务端框架，具有高性能、可伸缩、分布式的特点。它帮你省去搭建业务框架的工作——不用重复造轮子，把精力放在游戏逻辑本身。

框架基于 **NATS** 进行消息分发，依托 **Goroutine** 的优势实现 **Actor 模型**，按业务需要可以构建成千上万个 Actor 实例，方便玩家与玩家之间、模块与模块之间通信。

## 核心思路

| 概念 | 说明 |
|------|------|
| [Actor 模型](/core/actor-model) | 每个 Actor 独占一个 goroutine 串行处理消息，Actor 内部状态无需加锁 |
| [组件管理](/core/component) | 用组件组合功能，框架统一管理生命周期，按需注册 |
| [通信 & 集群](/core/cluster) | 节点间基于 NATS 通信，支持本地配置 / NATS 主从 / etcd 三种发现方式 |
| [连接器](/core/connector) | 组件化的网络连接器，自带 TCP、WebSocket |
| [网络数据包](/core/net-packet) | 内置 Pomelo 与 Simple 两种协议，序列化支持 JSON / Protobuf |
| [Profile 配置](/core/profile) | 一份 JSON 配置管理所有参数，支持多环境与文件拆分 |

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
| Go | >= 1.24 | 必需 |
| NATS | >= 2.0 | 集群模式、`demo_cluster`、`test_discovery` |
| MySQL | — | 使用 [gorm 组件](/core/gorm) 时 |
| Redis | — | [data-config](/core/data-config) 用 Redis 做数据源时 |
| MongoDB | — | 使用 [mongo 组件](/core/mongo) 时 |
| etcd | v3 | 使用 [etcd 组件](/core/etcd) 做发现服务时 |

## 版本

当前框架版本 **v1.6.8**，组件版本 **v1.5.0**。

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
