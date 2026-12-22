# 组件与 Actor 生命周期

这页把进程启动/关闭以及 Actor 运行期的完整生命周期讲清楚，内容对应框架源码 `application.go` / `cherry.go` / `net/actor/` / `net/discovery/`，并整理了 `_docs/lifecycle.md` 中的生命周期结论。

一句话原则：**组件（Component）管「存在与生命周期」，Actor 管「运行期行为与状态」**。

| 对象 | 定位 | 职责 |
|------|------|------|
| `Application` | 进程容器 | 持有组件、ActorSystem、Cluster、Discovery、NetParser |
| `IComponent` / `IComponentHandler` | 进程生命周期组件 | `IComponent` 是运行时句柄（`Name`/`App`），`IComponentHandler` 是生命周期回调；负责装配、初始化、释放与编排 |
| `Actor` | 运行期状态与执行单元 | 拥有可变状态、串行处理消息、通过消息通信 |
| `ActorSystem` | 运行期内核 | 创建/停止 Actor、消息与事件分发、时间轮定时器 |
| `Cluster` / `Discovery` | 集群通信与节点注册表 | NATS 传输、成员发现、心跳/超时、settings 同步 |
| `NetParser` / `Connector` | 前端接入层 | 协议编解码、连接器、Session、Agent Actor |

## 一、启动阶段

### 1. 构建与配置

```text
cherry.Configure / ConfigureNode
  └─ 创建 Application（profile.Init 或使用传入的 INode）
在 Startup() 之前（Application 状态为 Init）：
  ├─ app.Register(components...)      注册自定义组件
  ├─ app.AddActors(actors...)         登记业务 Actor handler
  ├─ app.SetSerializer / SetNetParser / SetActorOptions / SetDiscovery / SetCluster
  └─ app.OnStartup(...) / OnShutdown(...)
```

- `AppBuilder` 匿名嵌入 `Application` 值，`IApplication` 方法直接提升
- `Register` / `Remove` / `OnStartup` / `OnShutdown` / `AddActors` / `Set*` **只在 `Startup()` 之前有效**，启动后调用会被忽略并打印错误
- 组件分为两类：业务组件 `customComponents`（`Register` 注册）和框架内置组件（cluster / discovery / actorSystem / parser connectors）；**编排集中在 `AppBuilder`**
- 组件名（内置 + 自定义 + parser connectors 之间）必须唯一，重名会在 `AppBuilder.composeComponents()` 中直接 **panic**
- `Find` / `All` / `Remove` 仅面向 `customComponents`，不会暴露或移除内置组件

### 2. 组件编排与启动顺序

```text
AppBuilder.Startup():
  ├─ Cluster 模式：设置 cluster_component（NATS 传输）与 discovery_component
  │   （发现组件由 profile.cluster.discovery.mode 决定：default / nats / etcd）
  ├─ 解析 netParser 的 connectors（重名校验）
  ├─ 组装 startupComponents / shutdownComponents 并交给 Application
  └─ 注册 onStartupFn（前端 netParser.Load）
```

启动列表 `startupComponents` 固定顺序：

```
1. cluster_component     （NATS 传输，仅集群模式）
2. discovery_component   （发现服务，仅集群模式；Name 为 discovery）
3. 业务组件              （customComponents，注册顺序）
4. actor_component       （ActorSystem）
5. parser connectors     （netParser.Connectors()，如果有前端 parser）
```

关闭时 `shutdownComponents` 顺序相反：

```
parser connectors → actor_component → 业务组件（注册顺序）→ discovery → cluster
```

### 3. `Application.Startup()` 的钩子执行顺序

```text
SetApp      （遍历 startupComponents）
Init        （遍历 startupComponents）
OnAfterInit （遍历 startupComponents）
onStartupFn （按注册顺序执行；AppBuilder 在此调用前端 netParser.Load()）
running = true
OnRunning   （遍历 startupComponents）
阻塞等待退出信号 / Application.Shutdown()
```

要点：

- 全部组件的 `SetApp` 遍历完才进入 `Init`；全部 `Init` 完成才进入 `OnAfterInit`；`OnRunning` 在 `running` 置位后执行
- **`actorSystem` 排在业务组件之后**：它的 `OnAfterInit()`（创建 `AddActors` 注册的 Actor）在业务组件的 `OnAfterInit()` 之后执行
- **`actorSystem` 的时间轮在 `SetApp` 阶段启动**（`SetApp` 阶段会遍历完整个列表），所以业务组件在 `Init` 中就可以创建 Actor / 使用时间轮
- **`OnAfterInit()` 在「所有组件 `Init()` 完成」之后**调用，适合做跨组件装配
- `onStartupFn` 在 `OnAfterInit()` 之后、`running=true` 之前执行；前端 `netParser.Load()` 由 `AppBuilder` 以回调形式注册到这里；如果 `isFrontend = true` 但没设置 `netParser`，会在执行该回调时 panic（`net packet parser is nil.`）
- **`OnRunning()` 在 `running=true` 之后、主 goroutine 上调用**，应保持非阻塞（启动 goroutine/定时器；discovery 的 ticker、连接器的监听都在这里启动）
- `Startup()` 不吞启动期 panic：组件 `Init` / `OnAfterInit` / `OnRunning` 的 panic 按 Go 默认方式向上抛出（带堆栈）；`defer clog.Flush()` 仍在退出前执行
- `Application.Startup()` 只能启动一次（重复调用打印 `Application has already started.` 并返回）

### 4. Actor 的创建时机

- `AddActors` 登记的 handler：由 `actor_component` 的 `OnAfterInit()` 依次调用 `CreateActor(actor.AliasID(), actor)` 创建
- `CreateActor` 内部是 `go actor.run()`，**不会等待 `OnInit` 完成**：Actor 的 `OnInit` 可能与业务组件的 `OnAfterInit` 并发执行
- 因此：
  > 业务组件的 `OnAfterInit()` 执行时，`AddActors` 创建的 Actor 尚未创建（`OnInit` 更未完成）。
  > 需要访问这些 Actor 时请放到 `OnRunning()` 或 OnStartup 回调；Actor 的 `OnInit` 不要依赖业务组件在其 `OnAfterInit` 中才准备好的状态。
- 在 `InitState`（`OnInit` 返回前）收到的消息/事件会先入队，`OnInit` 返回进入 `WorkerState` 后再处理，不会丢消息

### 5. 发现服务的启动时序

**default（file）模式**

- `ComponentDefault.Init()` 读取 profile 的 `node` 配置直接填充成员表；没有后台注册/心跳；成员表在 `Init` 完成时即可用

**nats 模式（单 server）**

- 定位：单 server 的 server/client 发现，适合中小规模集群；server 是单点，无选举/故障转移
- 前提：NATS 稳定；NATS core 为 at-most-once，断线/重连期间的消息不会重放
- `Init()`：加载 `cluster.nats` 配置、建立 discovery NATS 连接、把 self 加入本地成员表
- `OnRunning()`：server 启动单 run loop；client 启动注册/心跳 ticker（先发全量注册再按间隔心跳）
- client 在进入 Running 状态后才会注册，`Init` / `OnAfterInit` 里的跨节点 RPC 通常找不到其他节点
- 心跳间隔取自节点 `__settings__`：`cluster_heartbeat_interval`（默认 1s），server 超时 `cluster_heartbeat_timeout`（默认 3s）

**etcd 模式**

- 独立模块 `components/etcd`，不会自动注册；必须在 `Startup()` 前 `cherryDiscovery.Register(cherryETCD.New())`，并配置 `cluster.discovery.mode = "etcd"`
- `Init()`：加载配置、构建 etcd 客户端，把 self 加入本地成员表
- `OnRunning()`：启动 `runLoop`，建立会话（lease + put + 快照 + watch）
- `OnStop()`：取消轮询、删除自身 key、关闭客户端

**Standalone**

- 不注册 cluster / discovery：`App().Discovery()` / `App().Cluster()` 为 nil，业务调用前需判空

## 二、运行阶段

### Actor 生命周期

```text
AliasID() → OnInit() → [消息 / 事件 / 定时器循环] → OnStop()
```

- 每个 Actor 一个 goroutine，消息串行处理；Actor 内部状态无需加锁；跨 Actor 共享状态需要显式同步或消息传递
- 子 Actor 只能由父 Actor 创建，父 Actor 退出时子 Actor 随之退出
- `PostEvent` 在投递时匹配订阅，**晚于事件创建的 Actor 收不到该事件**
- 状态机、创建/停止细节与管理 API 见 [Actor 模型 - Actor 生命周期与管理](/core/actor-model#actor-生命周期与管理)

### 跨节点通信

- Actor 的远程调用经 `Cluster` 路由，目标地址由 `Discovery` 成员表决定
- nats 模式下成员可见性发生在节点注册之后（client 在 `Running` 后由 ticker 注册；server 收到注册后加入成员表）
- 因此：**nats 模式的 `Init` / `OnAfterInit` 中不要做跨节点 RPC**；需要启动后跨节点的动作应放在 `OnRunning` 之后（异步等待/重试）。file 模式虽然 `Init` 已加载成员，也建议等目标节点就绪后再调用
- nats client 找不到 server 时不会注册，成员表只有自己；依赖其它节点的逻辑需要处理这种情况
- 没有统一的“注册完成”钩子（如 `OnRegistered` / `Joined`），需要时自行观察成员表或实现等待逻辑

### 组件运行期的并发契约

- 组件生命周期回调（`SetApp` / `Init` / `OnAfterInit` / `OnRunning` / `OnBeforeStop` / `OnStop`）在主 goroutine 串行执行
- 组件的导出方法可能被任意 Actor、连接器、后台 goroutine 调用：**组件必须保证运行期方法并发安全，或明确只允许在初始化阶段调用**
- Discovery 的读接口（`GetMember` / `Map` / `ListByType` / `Random`）返回**内部不可变成员**，不加锁、不拷贝：
  - 调用方必须只读，不能修改返回的 member 或 `GetSettings()` 的 map
  - 更新会替换成员对象，之前的指针不再变化，需要重新查询
- protobuf `Marshal` 可能修改消息内部状态，序列化前要 clone，不能并发序列化同一个对象

## 三、关闭阶段

### 1. 触发与顺序

```text
收到 SIGINT / SIGQUIT / SIGTERM 或 Application.Shutdown()
  → 应用进入 Stopping，dieChan 关闭
  → onShutdownFn 回调（逐个 panic 保护，错误只告警）
  → OnBeforeStop：connectors → actor_component → 业务组件（注册顺序）→ discovery → cluster
  → OnStop：     connectors → actor_component → 业务组件（注册顺序）→ discovery → cluster
  → 应用进入 Stopped
```

- 内置组件与业务组件的阶段顺序由 `AppBuilder` 编排；业务组件列表只有 `customComponents`
- **connectors 最先停止**：前端先停止接入，关停期间不再有新连接
- **actor_component 在业务组件之前停止**：`System.Stop()` 停止时间轮、`Exit` 所有 Actor 并等待它们退出；之后业务组件在 `OnStop` 中关闭数据库/Redis/队列时，Actor 已经退出，避免 use-after-close
- **discovery / cluster 最后停止**：业务资源释放后再关闭集群通信
- nats 模式下，discovery client 在 `OnStop` 中先发送 `unregister` 并 flush，再关闭连接；崩溃节点仍由 server 心跳超时移除并广播快照
- `OnBeforeStop` / `OnStop` 与 `onShutdownFn` 的 panic 会被框架捕获并记录日志（`cutils.Try`），不影响其它组件继续清理

### 2. `Application.Shutdown()`

- 通过关闭 `dieChan` 通知启动协程，**本身不阻塞**
- 约定由单 goroutine 串行调用一次（不要在 `Startup` 初始化阶段并发调用）；重复顺序调用在看到 Stopping / Stopped 后直接忽略

## 四、生命周期规则总结

1. **Component 只做进程生命周期**：装配、初始化、启停编排；不要把它当运行期通信总线或业务状态容器
2. **Actor 拥有运行期状态**：所有可变的、并发访问的业务状态应归 Actor；跨 Actor 共享要显式同步
3. **发现/注册就绪是运行期事实，不是组件生命周期钩子**：框架提供进程级的 `OnRunning`（`Running` 置位后调用），但没有“注册完成”钩子（`OnRegistered` / `Joined`）
4. **nats 模式下跨节点 RPC 不在 `Init` / `OnAfterInit` 中做**：client 尚未注册，成员表不完整；file 模式虽在 `Init` 加载成员，也不建议依赖启动期调用
5. **单进程 / Standalone**：没有 discovery / cluster；`App().Discovery()` / `App().Cluster()` 为 nil；跨节点能力不可用
6. **发现服务是运行期服务**：`App().Discovery()` 与 `App().Cluster()` 暴露的是运行期能力，和组件的生命周期身份是两件事

## 五、速查

### 组件钩子

| 钩子 | 线程 | 时机 | 典型用途 |
|------|------|------|----------|
| `SetApp(app)` | 主协程 | 所有组件 `Init` 之前 | 注入 Application；Actor 系统在此启动时间轮 |
| `Init()` | 主协程 | 按编排顺序 | 加载配置、建立连接、发布初始状态 |
| `OnAfterInit()` | 主协程 | 所有 `Init` 完成之后 | 跨组件装配、发现其它自定义组件 |
| `OnRunning()` | 主协程 | `running=true` 之后、按编排顺序 | 启动心跳/后台循环/监听；不要阻塞 |
| `OnBeforeStop()` | 主协程 | 关闭开始、按关闭顺序 | 发停止信号、停止接收新请求 |
| `OnStop()` | 主协程 | 所有 `OnBeforeStop` 之后、按关闭顺序 | 释放连接/资源 |

### 节点模式

| 模式 | cluster / discovery | 跨节点能力 |
|------|---------------------|-----------|
| `cherry.Cluster` | 按 `cluster.discovery.mode` 创建 | 可用（注册成功后） |
| `cherry.Standalone` | 不创建，二者为 nil | 不可用 |

### 关键文件

- `application.go`：组件生命周期、启动/关闭顺序
- `cherry.go`：`AppBuilder` 编排、启动回调
- `net/actor/`：Actor 内核、事件、定时器
- `net/discovery/`：成员发现、心跳、超时
- `net/parser/`：前端连接器、Session / Agent Actor
- `components/etcd/`：etcd 发现后端（独立模块，手动注册）

延伸阅读：[组件管理](/core/component) · [Actor 模型](/core/actor-model) · [架构总览](/guides/architecture)
