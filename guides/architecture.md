# 架构总览

这页用一张图把 Cherry 的整体结构讲清楚。建议在读完[关于 Cherry](/guides/cherry)之后先看这页，后面的具体页面都是在展开这里的某一块。

> **核心原则：组件（Component）管「存在与生命周期」，Actor 管「运行期行为与状态」。** 组件负责进程启动/停止阶段的装配与资源释放；可变的、并发访问的业务状态与行为都归 Actor。

## 典型部署架构

下面是一张常见的分布式游戏服务端部署形态参考图（来自 cherry 仓库 README）：HTTP 无状态 Web 池 + 长连接网关池 + NATS/ETCD 消息骨干 + 业务节点池。

![Cherry 分布式游戏服务端典型部署架构](/cherry-architecture.jpg)

| 模块 | 路径 | 职责 |
|------|------|------|
| 应用装配 | `cherry.go` → `application.go` | 组件注册、生命周期编排、启动与停机 |
| Actor 执行 | `net/actor/` | 每 Actor 独立 goroutine、串行 mailbox、本地/远程/事件分发、定时器、子 Actor |
| 集群通信 | `net/cluster/` + `net/nats/` + `net/discovery/` | 跨节点 RPC、NATS 传输、成员发现与心跳 |
| 前端接入 | `net/parser/` + `net/connector/` | 协议编解码、连接器、Session、Agent Actor |
| 消息与序列化 | `net/message/` + `net/serializer/` | 进程内消息结构、跨节点编解码、Protobuf/JSON 序列化 |
| 契约接口 | `facade/` | `IApplication`、`IComponentHandler`、`IActorSystem`、`IDiscovery`、`ICluster` 等核心接口 |
| 配置与基础设施 | `profile/`、`logger/`、`code/`、`error/` | Profile 配置、日志、状态码、结构化错误 |
| 工具扩展 | `extend/` | 时间轮、ID、压缩、加密、集合、队列、限流等 21 个通用工具包 |

## 四条执行链

框架的代码可以按四条链路来理解，每条链路职责独立：

| 链路 | 关键路径 | 职责 |
|------|---------|------|
| **应用装配** | `cherry.go` → `application.go` | 组件注册、生命周期、启动 |
| **Actor 执行** | `net/actor/` | 每个 Actor 一个 goroutine、串行邮箱、本地/远程/事件分发 |
| **集群通信** | `net/cluster/` + `net/nats/` + `net/discovery/` | 跨节点 RPC、NATS 传输、成员发现 |
| **前端接入** | `net/parser/` + `net/connector/` | 协议编解码、session、Agent Actor、WebSocket/TCP |

```
                         ┌──────────────────────────────┐
                         │         你的业务代码          │
                         │   Actor / Component / 配表    │
                         └──────────────┬───────────────┘
                                        │
        ┌───────────────────────────────┼───────────────────────────────┐
        │                               │                               │
┌───────▼────────┐            ┌─────────▼─────────┐           ┌─────────▼────────┐
│   应用装配      │            │    Actor 执行      │           │    集群通信       │
│ cherry.go      │            │   net/actor/      │           │  net/cluster/    │
│ application.go │◀──────────▶│  每个 Actor 一个    │◀─────────▶│  net/nats/       │
│                │            │  goroutine + 串行   │           │  net/discovery/  │
│ 组件注册/生命周期 │            │  邮箱（4 条通路）    │           │  跨节点 RPC/发现   │
└───────┬────────┘            └─────────▲─────────┘           └──────────────────┘
        │                               │
        │                     ┌─────────┴─────────┐
        └────────────────────▶│    前端接入        │
                              │  net/parser/      │
                              │  net/connector/   │
                              │  编解码/Agent 连接 │
                              └─────────▲─────────┘
                                        │
                                   tcp / websocket
                                        │
                                    客户端
```

## 启动顺序

理解启动顺序能解释很多「为什么这里拿不到那个组件」的问题。v1.8.x 的组件编排集中在 `AppBuilder`，`Application` 只按编排好的列表执行。

```
1. cherry.Configure(...)                    创建 Application，读 profile
2. 在 Startup() 之前配置（之后调用会被忽略）：
   ├─ app.Register(...)                     注册自定义组件
   ├─ app.AddActors(...)                    注册业务 Actor
   ├─ app.SetSerializer / SetNetParser / SetActorOptions / SetDiscovery / SetCluster
   └─ app.OnStartup(...) / OnShutdown(...)   注册启动/停止钩子
3. AppBuilder.Startup()
   ├─ 集群模式：设置 cluster_component（NATS）与 discovery_component（按 cluster.discovery.mode）
   ├─ 解析 netParser 里的 connectors（TCP / WebSocket 连接器）
   ├─ 编排 startupComponents：cluster → discovery → 自定义组件 → actor → connectors
   ├─ 编排 shutdownComponents：connectors → actor → 自定义组件 → discovery → cluster
   └─ Application.Startup()
      ├─ 全部组件执行 SetApp → Init → OnAfterInit（按 startupComponents 顺序）
      ├─ 执行 onStartup 回调（前端在此调用 netParser.Load() 并绑定连接器）
      ├─ 应用进入 Running 状态
      ├─ 全部组件执行 OnRunning（按 startupComponents 顺序；连接器在此开始监听）
      └─ 阻塞等待退出信号或 Shutdown()
4. 收到 SIGINT/SIGQUIT/SIGTERM 或调用 Shutdown()
   ├─ 执行 onShutdown 回调
   ├─ 所有组件执行 OnBeforeStop（按 shutdownComponents 顺序）
   └─ 所有组件执行 OnStop（按 shutdownComponents 顺序，与启动顺序相反）
```

::: tip 几个关键推论
1. **自定义组件在 Init 时就能拿到 `Cluster()` / `Discovery()` 引用** —— 集群组件、发现组件排在自定义组件之前初始化
2. **`OnAfterInit()` 里才能安全访问其它组件** —— 此时所有组件的 `Init()` 都已完成
3. **`AddActors` 注册的 Actor 在 `actor_component` 的 `OnAfterInit()` 中创建** —— 也就是自定义组件 `OnAfterInit()` 之后；需要访问 Actor 时放到 `OnRunning()` 或用 `OnStartup`
4. **注册与配置只在启动前有效** —— `Startup()` 之后调用 `Register()` / `AddActors()` / `Set*` 会被忽略；组件名（内置 + 自定义 + 连接器）重复会在启动时 panic
5. **`Find()` / `All()` / `Remove()` 只面向自定义组件** —— 内置组件不通过它们暴露
:::

::: warning 前端节点必须设置解析器
`isFrontend = true` 但没有调用 `SetNetParser(...)` 会在启动回调阶段**panic**（`net packet parser is nil.`）。这是框架刻意的检查——前端节点不接收客户端连接是没有意义的。
:::

## 一条消息的完整路径

以客户端发一条业务消息为例：

```
① 客户端
   │  ws/tcp 字节流
   ▼
② connector（net/connector/）
   │  OnRunning 开始监听，接受连接后通过 OnConnect 交给 parser
   ▼
③ parser（net/parser/pomelo/ 的 Gate）
   │  ① 解 package 头（type + length）
   │  ② 解 message 头（flag + mid + route）
   │  ③ 交给 onDataRoute
   ▼
④ 路由决策
   ├─ 目标 nodeType == 本节点  → LocalDataRoute → PostLocal（进程内，不序列化）
   └─ 否则                    → ClusterLocalDataRoute → NATS 发到目标节点
   ▼
⑤ Actor 邮箱
   │  投递到 Local 队列
   ▼
⑥ Actor goroutine
   │  ① 反序列化参数（此时才 Unmarshal）
   │  ② 按 funcName 找到注册的处理函数
   │  ③ 调用
   ▼
⑦ 处理函数
   │  Response / Push / Call 其它 Actor
   ▼
⑧ 回程：序列化 → parser 编码 → 客户端
```

几个容易误解的点：

- **每条客户端连接对应一个独立的 Agent Actor**（v1.8.x 起）。`pomelo.Gate` 负责组装协议、连接器和连接接入，本身不是 Actor；连接建立时 `Gate` 以 `sid` 为 actorID 创建 `AgentActor`，路径是 `{nodeID}.{sid}`。
- **第 ③ 步不做反序列化**。body 一路以原始 `[]byte` 传到第 ⑥ 步的调用处才 `Unmarshal`。所以「反序列化失败」的报错出现在 Actor 调用处，不是网络层。
- **第 ④ 步的「本地」指进程内**。同一节点内 Actor 之间的 `Call` / `CallWait` 走的是 remote 队列，不是 local。
- **第 ⑥ 步是串行的**。同一个 Actor 的所有处理函数依次执行，不会并发——这就是 Actor 内部字段不用加锁的原因。

协议字节格式详见 [Pomelo 协议规范](/advanced/pomelo-protocol)。

## Actor 执行模型

```
        ┌──────────────── 一个 Actor ────────────────┐
        │                                            │
  ┌─────▼─────┐  ┌──────────┐  ┌─────────┐  ┌────────┐
  │   local   │  │  remote  │  │  event  │  │ timer  │   四条通路
  │  queue    │  │  queue   │  │  queue  │  │  ch    │   各自 FIFO
  └─────┬─────┘  └────┬─────┘  └────┬────┘  └───┬────┘
        │             │             │           │
        └─────────────┴──────┬──────┴───────────┘
                             │
                    ┌────────▼────────┐
                    │  单个 goroutine  │  ← 串行处理，无需加锁
                    │  select 循环     │
                    └────────┬────────┘
                             │
                    ┌────────▼────────┐
                    │  Actor 内部状态  │  userMap / 计数器 / 缓存…
                    └─────────────────┘
```

| 通路 | 触发方式 |
|------|---------|
| Local | 客户端消息经路由投递，`PostLocal` |
| Remote | 其它 Actor 的 `Call` / `CallWait`（**同节点也是这条**） |
| Event | `PostEvent` 订阅/发布 |
| Timer | Actor 的 `p.Timer().Add(...)` |

::: warning 不要在 Actor 里做阻塞操作
一个 Actor 只有一个 goroutine。在回调里做同步 HTTP、等锁、长时间计算，会**卡住整个 Actor 的后续消息**。需要阻塞操作时用 `Call` 交给别的 Actor，或用 `cutils.Try` 包一层。

子 Actor 各自运行在**独立的 goroutine** 上，与父 Actor、兄弟 Actor 并发执行；父子之间共享的数据需要显式同步，或者通过消息传递。
:::

Actor 的详细 API 见 [Actor 模型](/core/actor-model)。

## 节点与集群

一个 Cherry 进程 = 一个**节点**，节点有类型（nodeType）和 id（nodeID）。

```
                     ┌─────────────────┐
                     │   NATS 服务器    │  ← 所有节点间的通信总线
                     └────────┬────────┘
          ┌──────────────┬────┴────┬──────────────┐
          │              │         │              │
    ┌─────▼─────┐  ┌─────▼────┐  ┌─▼──────┐  ┌────▼─────┐
    │  master   │  │   gate   │  │  game  │  │   web    │
    │ 发现服务   │  │  网关     │  │ 逻辑服  │  │  HTTP    │
    └───────────┘  └──────────┘  └────────┘  └──────────┘
        ↑ 注册/心跳      ↑ 客户端连接    ↑ 玩家 Actor    ↑ 浏览器
```

| 概念 | 说明 |
|------|------|
| **节点类型** | 由 profile 中 `node` 段的键决定，如 `gate` / `game` / `web` |
| **节点 id** | 每个节点的唯一标识，节点靠它在 profile 里查出自己的配置 |
| **发现服务** | 维护「集群里有哪些节点」，支持 `default` / `nats` / `etcd` 三种后端 |
| **集群通信** | 固定走 NATS，框架封装好 subject 与请求应答 |
| **Actor 路径** | `节点id.ActorID` 或 `节点id.ActorID.子id`，跨节点寻址靠它 |

### 节点 ID（nodeID）

节点是 Cherry 应用的基本部署单元，`nodeID` 是集群内节点的**全局唯一标识**：

- 启动时通过 `cherry.Configure(profilePath, nodeID, isFrontend, mode)` 传入
- profile 的 `node` 配置中通过 `node_id` 匹配节点，支持三种写法：精确字符串（`"game-1"`）、正则（以 `^` 开头 `$` 结尾，如 `"^game-[0-9]+$"`）、数组（`["game-1", "game-2"]`）
- `nodeID` 同时是：Actor 路径前缀（`{nodeID}.{actorID}`）、NATS Subject 中的节点标识、发现服务成员表的 key、日志公共字段 `nodeid`
- nats 发现模式下，同一 `nodeID` 重复启动时新实例会接管该节点并踢除旧实例，部署时应保证唯一

### 节点类型（nodeType）

节点类型用于对节点分组，由 profile 中 `node` 下的 key 决定，框架不写死类型名称，可以自由扩展。常见拆分方式：

| 类型（示例） | 典型职责 |
|--------------|----------|
| `gate` | 网关/接入层，维持客户端连接与转发 |
| `game` | 游戏逻辑服 |
| `map` | 地图/场景服 |
| `master` | 中心管理服，协调全局状态 / 发现服务 |
| `web` | HTTP 接口服 |
| `chat` | 聊天服 |
| `record` | 数据记录/落库服 |
| `match` | 匹配服 |
| `exchange` | 交易服 |
| `ops` | 运维/后台服 |

节点类型参与路由与发现：`Discovery().ListByType(nodeType)` / `Random(nodeType)`、`CallType(nodeType, actorID, funcName, arg)`、`Cluster().PublishRemoteType(nodeType, msg)`，以及 Pomelo 路由 `{nodeType}.{handleName}.{method}`。

`nats` 发现模式由单个 server 节点维护成员表：server 在内部单 run loop 中合并注册/心跳/超时事件，并以**全量快照**广播给所有 client（带 `server_epoch` 与 `revision`）；client 按快照更新本地成员表。细节见 [通信 & 集群](/core/cluster)。

## 全局状态与限制

框架有若干**包级全局变量**，因此：

::: warning 一个进程只能有一个 Application
这些是包级单例，多个 Application 会互相冲突：

| 包 | 全局状态 |
|----|---------|
| `profile/` | `cfg`（路径、合并后的配置树、env、debug、printLevel） |
| `logger/` | `defaultManager` / `DefaultLogger` |
| `net/discovery/` | `discoveryMap`（发现组件注册表） |

需要多个实例请拆成多个进程。
:::

## 关键约定

| 约定 | 说明 |
|------|------|
| Actor 路径 | `{nodeID}.{actorID}` 或 `{nodeID}.{actorID}.{childID}`；`nodeID` 留空（如 `.room`）表示本节点 |
| 组件名唯一 | `Name()` 在 Application 内（含内置组件、连接器）必须唯一，重名在启动时 panic |
| 注册与配置时机 | `Register()` / `AddActors()` / `Set*` / `OnStartup` / `OnShutdown` 只在 `Startup()` 之前有效 |
| Actor 系统组件 | 框架自动注册 `actor_component`，**不要手动注册** |
| 集群组件 | 集群模式下框架自动注册 `cluster_component` + 发现组件（Name 为 `discovery`） |
| `Startup()` 会阻塞 | 它不是「初始化后返回」，而是阻塞到进程退出 |
| 子 Actor 限制 | 只能由父 Actor 创建，**子 Actor 不能再创建孙 Actor**；子 Actor 不能 `CallWait` 父 Actor |
| 消息对象 | `Message` 由 Go GC 管理，没有对象池，也不需要 `Recycle()` |
| 组件生命周期 | `SetApp → Init → OnAfterInit → OnRunning`；关闭 `OnBeforeStop → OnStop` |

## 下一步

- [组件管理](/core/component) —— 应用装配链路的展开
- [Actor 模型](/core/actor-model) —— Actor 执行链路的展开
- [通信 & 集群](/core/cluster) —— 集群通信链路的展开
- [网络数据包](/core/net-packet) —— 前端接入链路的展开
- [编写一个 Cherry 服务器](/guides/code-cherry) —— 动手跑起来
