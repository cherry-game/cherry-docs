# 版本迁移指南

从旧版本升级 Cherry 时需要注意的破坏性变更。按**影响的严重程度**排序，最新的大版本变化放在前面。

::: tip 先确认你的起点
查一下当前用的版本：

```bash
grep "cherry-game/cherry " go.mod
```

- **v1.2.x 及更早** —— 入口写法完全不同，见下面第一节
- **v1.3.x ~ v1.4.x** —— 主要改组件 import 路径和 API 改名
- **v1.5.x ~ v1.6.x** —— 接口扩展与协议细节
- **v1.7.x** —— pomelo 前端改为 Gate/AgentActor；Actor 内核重构；消息对象池移除
- **v1.8.x** —— 组件生命周期重构、Go 1.26、移除 RpcAddress；当前最新为 **v1.8.2**
:::

## 一、入口从全局函数改为 Builder（v1.3.0）

**这是早期最大的一次改动。** v1.2.x 用的是包级全局函数，v1.3.0 起改成 builder 模式。

### 旧写法（v1.2.x）

```go
func main() {
	// 三个参数：profile 目录、profile 名、节点 id
	app := cherry.Configure("./config", "profile-dev", "game-1")

	// 包级函数逐个设置
	cherry.SetSerializer(cserializer.NewJSON())
	cherry.SetHeartbeat(30 * time.Second)
	cherry.SetDictionary(dict)
	cherry.SetDataCompression(true)

	// 包级函数注册
	cherry.RegisterComponent(myComponent)
	cherry.RegisterHandler(handler)
	cherry.RegisterConnector(conn)
	cherry.AddNodeRouter("game", routingFunc)

	// 单独启动
	cherry.Run(true, cherry.Cluster)
}
```

### 新写法（v1.3.0+，v1.8.x 当前形态）

```go
func main() {
	// 四个参数：配置路径、节点 id、是否前端节点、节点模式
	app := cherry.Configure("./config/profile.json", "game-1", true, cherry.Cluster)

	app.Register(myComponent)
	app.AddActors(&ActorGame{})

	// v1.8.x：解析器使用 Gate，协议参数挂在 Gate.Command() 上
	gate := pomelo.NewGate(app)
	gate.Command().SetHeartbeat(30 * time.Second)
	gate.AddConnector(conn)
	gate.Command().SetOnDataRoute(routingFunc)
	app.SetNetParser(gate)

	app.Startup()
}
```

### 对照表

| v1.2.x | 当前（v1.8.x） | 说明 |
|--------|----------------|------|
| `Configure(dir, name, nodeID)` | `Configure(filePath, nodeID, isFrontend, mode)` | 返回 `*AppBuilder` |
| `Run(isFrontend, mode)` | `app.Startup()` | 启动方式移入 builder |
| `RegisterComponent(c)` | `app.Register(c)` | |
| `RegisterHandler(h)` | 由 Actor 的 `Local()` / `Remote()` 注册替代 | 处理函数模型整体换成了 Actor |
| `RegisterConnector(conn)` | `gate.AddConnector(conn)` | 连接器改挂在网络解析器上 |
| `RegisterCommand(cmd)` | — | 命令机制已移除 |
| `AddNodeRouter(type, fn)` | Actor 路径 + `gate.Command().SetOnDataRoute(fn)` | 路由模型重写 |
| `SetSerializer(s)` | `app.SetSerializer(s)` | 需在 `Startup()` 前设置 |
| `SetHeartbeat(d)` | `gate.Command().SetHeartbeat(d)` | |
| `SetDictionary(d)` | `gate.Command().SetDictionary(d)` | |
| `SetDataCompression(b)` | `gate.Command().SetDataCompression(b)` | |
| `cherry.App()` | 通过 `app` 变量或组件内的 `App()` | 不再有包级全局 Application |
| `PostEvent(e)` | `app.ActorSystem().PostEvent(data)` | |

::: warning 不要照抄网上的老教程
`cherry.Configure` 的三参数写法、`cherry.Run(...)`、`cherry.RegisterComponent(...)`、`pomelo.NewActor("user")` 这些**都不存在**了。看到这类代码说明它针对的是旧版本。
:::

### 处理函数模型的改变

v1.2.x 用「注册 handler」，v1.3.0 起统一为 Actor：

```go
// 旧：注册一个 handler 处理某类消息
type MyHandler struct{}
func (h *MyHandler) Handle(ctx context.Context, session *csession.Session, msg *cmsg.Message) { }

// 新：写一个 Actor，在 OnInit 里注册函数
type MyActor struct{ cactor.Base }
func (p *MyActor) AliasID() string { return "my" }
func (p *MyActor) OnInit() {
	p.Local().Register("handle", p.handle)
}
```

## 二、组件迁出独立仓库（v1.4.0）

组件从 cherry 主仓库迁到了 [`cherry-game/components`](https://github.com/cherry-game/components)，**模块路径变了**。

| 旧路径 | 新路径 |
|--------|--------|
| `github.com/cherry-game/cherry/components/cron` | `github.com/cherry-game/components/cron` |
| `github.com/cherry-game/cherry/components/data-config` | `github.com/cherry-game/components/data-config` |
| `github.com/cherry-game/cherry/components/etcd` | `github.com/cherry-game/components/etcd` |
| `github.com/cherry-game/cherry/components/gin` | `github.com/cherry-game/components/gin` |
| `github.com/cherry-game/cherry/components/gops` | `github.com/cherry-game/components/gops` |
| `github.com/cherry-game/cherry/components/gorm` | `github.com/cherry-game/components/gorm` |
| `github.com/cherry-game/cherry/components/mongo` | `github.com/cherry-game/components/mongo` |

规律很简单：**去掉中间那段 `cherry/`**。

```bash
# 批量替换（Mac/Linux）
grep -rl "cherry-game/cherry/components/" --include="*.go" . \
  | xargs sed -i '' 's|cherry-game/cherry/components/|cherry-game/components/|g'

# 然后重新拉依赖
go mod tidy
```

::: tip 组件版本独立了
迁出后组件按模块独立打 tag（如 `cron/v1.8.2`）。当前框架是 **v1.8.2**，组件各模块也都是 **v1.8.2**，各组件模块的 `go.mod` 依赖 `cherry v1.8.2`。
:::

## 三、Go 版本要求提高

| 框架版本 | 要求 |
|----------|------|
| v1.3.x ~ v1.4.11 | Go 1.18 |
| v1.4.12 起 | Go 1.23 |
| v1.5.0 ~ v1.7.x | Go 1.24 |
| **v1.8.0 起** | **Go 1.26**（`go.mod` 声明 `go 1.26.0`） |

::: tip etcd 组件已适配
`components/etcd` 已与框架同步到 v1.8.2（`go.mod` 依赖 cherry v1.8.2），不再有「只能停在 v1.5.0」的限制；`etcd` 组件与其他组件一样要求 Go >= 1.26。详见 [etcd 组件](/core/etcd)。
:::

## 四、v1.7.x / v1.8.0 破坏性变更

如果你从 v1.6.x 或更早升级到 v1.8.x，下面这些是必须处理的改动。

### 1. 组件接口与生命周期重构（v1.8.0）

`IComponent` 拆分为「运行时句柄」与「生命周期回调」，嵌入基类改名：

```go
// 旧（v1.6.x）
type IComponent interface {
	Name() string
	App() IApplication
	IComponentLifecycle
}

type IComponentLifecycle interface {
	Set(app IApplication)
	Init()
	OnAfterInit()
	OnBeforeStop()
	OnStop()
}

type MyComponent struct {
	cfacade.Component
}

// 新（v1.8.x）
type IComponent interface {
	Name() string
	App() IApplication
}

type IComponentHandler interface {
	IComponent
	SetApp(app IApplication)
	Init()
	OnAfterInit()
	OnRunning() // 新增：应用进入 Running 状态后调用
	OnBeforeStop()
	OnStop()
}

type MyComponent struct {
	cfacade.ComponentBase
}
```

其他行为变化：

- 组件编排改由 `AppBuilder` 负责：启动顺序固定为 `cluster → discovery → 自定义 → actor → connectors`，关闭逆序
- `Register/Remove/OnStartup/OnShutdown/AddActors/Set*` 只在 `Startup()` 之前有效，启动后调用会被忽略
- 组件名（内置 + 自定义 + 连接器）重复会在启动时 panic；`Name()` 为空也会被拒绝
- `Find()` / `All()` / `Remove()` 只面向通过 `Register()` 注册的自定义组件
- `AppBuilder` 匿名嵌入 `Application` **值**（不是指针），前端 `netParser.Load()` 改由 `OnStartup` 回调在 `OnAfterInit` 后执行
- `INetParser.Load()` 去掉了参数

### 2. 前端解析器改为 Gate + 每连接 Agent Actor（v1.7.x 引入）

```go
// 旧（v1.6.x）
agentActor := pomelo.NewActor("user")
agentActor.AddConnector(cconnector.NewWS(":34590"))
agentActor.SetHeartbeat(60 * time.Second)
agentActor.SetDictionary(dict)
agentActor.SetDataCompression(true)
agentActor.SetWriteBacklog(64)
agentActor.SetSysData("key", "value")
agentActor.SetReadMaxPacketSize(1 << 20)
agentActor.SetWriteMaxPacketSize(1 << 20)
agentActor.SetOnNewAgent(func(newAgent *pomelo.Agent) {
	newAgent.AddOnClose(func(agent *pomelo.Agent) { /* ... */ })
})
agentActor.SetOnDataRoute(onDataRoute)
app.SetNetParser(agentActor)

// 新（v1.8.x）
gate := pomelo.NewGate(app)
gate.AddConnector(cconnector.NewWS(":34590"))
gate.Command().SetHeartbeat(60 * time.Second)
gate.Command().SetDictionary(dict)
gate.Command().SetDataCompression(true)
gate.Command().SetWriteBacklog(64)
gate.Command().SetSysData("key", "value")
gate.Command().SetReadMaxPacketSize(1 << 20)
gate.Command().SetWriteMaxPacketSize(1 << 20)
gate.Command().SetOnDataRoute(onDataRoute)
gate.SetNewAgentFunc(func(agent *pomelo.Agent) cfacade.IActorHandler {
	a := &myAgentActor{AgentActor: *pomelo.NewAgentActor(agent)}
	agent.AddOnClose(a.onClose)
	return a
})
app.SetNetParser(gate)
```

- `pomelo.NewActor` 已移除，`Gate` 不再是 Actor，也不再存在 `<节点id>.user.<sid>` 子 Actor
- 每条客户端连接对应一个**独立的 Agent Actor**：`actorID = sid`，路径 `{nodeID}.{sid}`
- 协议配置（心跳、字典、压缩、包大小、路由函数等）从解析器 Actor 移到 `Gate.Command()`，必须在 `Gate.Load()` 前完成
- 新连接回调 `SetOnNewAgent` 改为 `gate.SetNewAgentFunc`，在 `agent.Run()` 前同步调用，这是注册 `Agent.AddOnClose` 的唯一正确时机
- 默认 `pomelo.NewAgentActor(agent)` 已处理 `response` / `push` / `kick`，业务可嵌入 `pomelo.AgentActor` 扩展；框架不会自动回收连接 Actor，断线后需业务投递消息并在 Actor 中调用 `Exit()`
- simple 解析器仍是解析器 Actor 模式，`simple.NewActor(app, agentActorID)` 需要传入 app；新增 `SetMaxDataLength`，数据上限不再固定为 4096

### 3. Actor / Cluster 返回码与错误模型（v1.7.3 / v1.8.0）

- `ICluster.RequestRemote` 返回值从 `([]byte, int32)` 改为 `([]byte, error)`；跨节点失败通过 error（如 `*cherryError.ClusterNodeNotFoundError`、`*cherryError.CodeError`）返回
- Actor `Call` / `CallWait` / `CallType` 统一返回 `int32` 状态码（`cherryCode`）；新增 38–42 号状态码（子 Actor 调父、消息为 nil、Actor 停止等）
- 远程处理函数不存在或 panic 时快速失败：同步调用方立刻收到 `RPCRemoteExecuteError`，不会再等到 `CallWait` 超时
- Actor 系统参数从运行期 setter 改为启动前选项：`app.SetActorOptions(cactor.WithCallTimeout(...), cactor.WithArrivalTimeout(...), cactor.WithExecutionTimeout(...), cactor.WithTimerTick(...), cactor.WithTimerHint(...))`；`ActorSystem()` 返回的接口不再有 `SetCallTimeout` 等方法
- 新增 `IActorInvokeError` 回调（`OnLocalInvokeError` / `OnRemoteInvokeError` / `OnEventInvokeError`）与类型化错误（`*ActorInvokePanicError`、`*ActorInvokeEncodeArgsError`、`ActorInvokeAppNilError` 等）
- 子 Actor 运行在**独立 goroutine**上；子 Actor 不允许创建孙 Actor，也不允许 `CallWait` 父 Actor

### 4. 消息与序列化（v1.7.2 / v1.8.0）

- `Message` 对象不再来自对象池：直接 `cfacade.GetMessage()` 创建、由 GC 回收，**移除 `Recycle()`**；投递失败也无需归还
- 跨节点消息编解码拆出 `facade.IMessageCodec` 与 `net/message/codec`（默认 `ProtobufCodec`），集群组件可通过 `SetMessageCodec` 替换
- `Message` / `ActorPath` 类型移到 `net/message`，`facade` 中保留类型别名

### 5. 节点发现与配置（v1.8.0 / v1.8.1）

- `IMember` 移除 `GetAddress()`；`cproto.Member` 移除 `Address` 字段；profile `node` 节点移除 `rpc_address` 字段
- etcd 组件成员信息同样改为只存 `settings`，不再有地址字段
- **v1.8.1 nats 发现协议重构**：server 改为单 run loop 处理 inbox + 超时 ticker，成员变更以**全量快照**广播（headers 带 `server_epoch` + 递增 `revision`）；动作改为 client→server `register/heartbeat/update/unregister`、server→client `snapshot/kick/server_offline`（旧的 `add/update/remove/register_reply/register_required/check_timeout` 移除）；client 增加 `instance_id`，同 nodeID 新实例注册会 kick 旧实例；server 优雅下线广播 `server_offline`；server 重启后 client 有 3×心跳间隔宽限期避免误删成员。详见 [通信 & 集群](/core/cluster)。

## 五、API 改名与删除（历史汇总）

| 变更 | 生效版本 | 说明 |
|------|---------|------|
| `discovery.RegisterDiscovery()` → `Register()` | v1.3.0 | |
| `SessionEqual()` 移除 | v1.4.7 | 用 session 自身字段比较 |
| `BroadcastSession()` 移除 | v1.4.7 | 改用 `PushWithUIDS` 按 UID 推送 |
| `PushUIDS()` → `PushWithUIDS()` | v1.4.8 | 纯改名 |
| `RawReply()` → `RequestReply()` | v1.6.3 | 同时 `RawRequest()` 改为走普通 NATS Request |
| `Id` → `ID` 命名统一 | — | 如 `NodeId()` → `NodeID()` |
| protobuf import 换成 `google.golang.org/protobuf/proto` | — | 从旧的 `github.com/golang/protobuf` 迁移 |
| `Message.Recycle()` / 对象池移除 | v1.7.2 | Message 改为 GC 管理 |
| `pomelo.NewActor` 移除 → `pomelo.NewGate` | v1.7.x / v1.8.0 | 每连接独立 Agent Actor |
| `IComponent` 生命周期拆分 + `Component` → `ComponentBase` | v1.8.0 | `Set` → `SetApp`，新增 `OnRunning` |
| `ICluster.RequestRemote` 返回 `([]byte, error)` | v1.8.0 | 不再返回 `int32` |
| `IMember.GetAddress()` / `rpc_address` 移除 | v1.8.0 | 通信只依赖 NATS |
| `IDiscoveryComponent` 注册实现要求 `IComponentHandler` | v1.8.0 | 自定义发现组件需实现新生命周期 |

::: warning 别被老文档里的 API 误导
网上一些老教程和旧 README 里出现的 **`p.EventRegister(...)` 从来不是真实 API**——`p.Event()` 这个门面从 Actor 模型引入起就存在，代码里从未有过 `EventRegister`。类似的还有 `capp.ActorLogger`、两参数写法的 `NewTimeWheel(tick, hint)`，都是文档写错了而不是版本变化。

判断一个 API 是否真的存在过，用 `git grep` 在自己的版本上查一下最可靠。
:::

::: warning RawReply 只在 v1.6.2 短暂存在
`RawReply` 这个名字只在 v1.6.2 这一个版本里出现过，v1.6.3 就改成了 `RequestReply`。如果你正好用的 v1.6.2，升级时会遇到这个改名。
:::

## 六、协议层细节（v1.6.8）

pomelo 解析器的路由辅助函数**移除了 `session` 参数**：

```go
// v1.6.7 及更早
func DefaultDataRoute(agent *Agent, route *Route, msg *Message, session *cproto.Session)
func LocalDataRoute(agent *Agent, route *Route, msg *Message, session *cproto.Session, targetPath string)

// v1.6.8 起
func DefaultDataRoute(agent *Agent, route *Route, msg *Message)
func LocalDataRoute(agent *Agent, route *Route, msg *Message, targetPath string)
```

session 改由函数内部按 `agent.NewSession(msg.ID)` 构造。

::: warning 只有 pomelo 改了
simple 解析器的签名**没跟着改**，它的 `LocalDataRoute` 仍然接收 session，而 `DefaultDataRoute` 的参数顺序也与 pomelo 相反。两个协议不要一起改。详见 [网络数据包](/core/net-packet)。
:::

同属 v1.6.8 的相关变更：`Session` 结构拆出了带读写锁的 `SessionData`，`SetMID` / `GetMID` 从 map 改成了 proto 字段。这些是框架内部调整，业务代码一般不直接受影响。

## 七、v1.8.2 变化（接口扩展，非破坏）

- **`IDiscovery` 新增连接状态监听**：`OnConnect` / `OnDisconnect` / `OnReconnect`（回调入参为 `IApplication`），用于感知发现服务连通性变化，详见 [连接状态事件](/core/cluster#连接状态事件-v1-8-2)。老代码不受影响；**直接实现 `IDiscovery` / `IDiscoveryComponent` 的自定义发现后端需要补上这三个方法**（嵌入 `ComponentDefault` 可自动继承，并由后端在连接就绪 / 断开时调用 `NotifyConnected()` / `NotifyDisconnected()` 上报）
- **集群组件合并 NATS 连接**：`net/cluster` 由 `publishConnect` + `subscribeConnect` 两个连接合并为单个 `cluster` 连接，只影响资源占用，对外 API 与 subject 格式不变
- **`net/nats.Connect` 新增连接状态钩子**：`OnDisconnect(func(err error))` / `OnReconnect(func())` / `OnClosed(func())`，必须在 `Connect()` 之前注册
- nats 发现服务连接事件行为：被踢（`kick`）的 client 视为终态断开（`OnDisconnect` 触发一次后不再重连）；组件 `OnStop` 主动关闭不触发断开事件
- components 各模块（cron / data-config / etcd / gin / gops / gorm / mongo）依赖升级到 cherry v1.8.2，无公开 API 变化

## 八、v1.8.1 行为变化（无 API 破坏）

- **nats 发现协议重构**（详见 [通信 & 集群](/core/cluster#发现协议-v1-8-1)）：快照广播 + epoch/revision + 实例接管 kick + `server_offline` 通知；被踢的 client 会停止心跳、清空成员表并关闭 discovery 与 cluster 的 NATS 连接（进程不退出）
- `net/cluster` 集群组件新增 `Close()` 方法，`OnStop()` 内部调用
- `extend/string`：
  - 新增 `ToUint64 / ToUint64D`、`ToUint32 / ToUint32D`、`ToBool / ToBoolD`、`ToFloat32 / ToFloat32D`、`ToFloat64 / ToFloat64D`
  - `ToString` 新增支持 `int8` / `int16` / `uint8` / `uint16` / `float32` / `float64` / `bool`，无符号整数改用 `FormatUint`（修复大数溢出）
  - `SplitIndex` 对负数 index 返回 `false`
- 依赖升级：`gorilla/websocket v1.5.3`、`klauspost/compress v1.20.2`
- components 各模块（cron / data-config / etcd / gin / gops / gorm / mongo）依赖升级到 cherry v1.8.1，无公开 API 变化

## 九、接口扩展（非破坏性）

这些是**新增**方法，老代码不受影响，但自定义实现需要注意：

| 版本 | 新增 |
|------|------|
| v1.5.0 | `ICluster.Mode()`、`PublishRemoteType()`；`AppBuilder` 补上 `SetSerializer` / `SetDiscovery` / `SetCluster` |
| v1.6.1 | `ITimer.New()` / `NewOnce()`、`ITimerHandle.SetNext()` |
| v1.6.3 | `ICluster.RequestReply()`、`RawPublish()`、`RawRequest()` |
| v1.6.4 | `ICluster.RequestSync()` |
| v1.6.x | `IDiscovery.UpdateSetting()` / `UpdateSettings()` |
| v1.8.0 | `IActorInvokeError` 回调、`IMessageCodec`、`AppBuilder.SetActorOptions`、`OnRunning` 生命周期钩子 |
| v1.8.1 | `extend/string` 的 `ToBool` / `ToUint32` / `ToUint64` / `ToFloat32` / `ToFloat64` 系列 |
| v1.8.2 | `IDiscovery.OnConnect()` / `OnDisconnect()` / `OnReconnect()`；`net/nats.Connect` 的 `OnDisconnect` / `OnReconnect` / `OnClosed` 钩子 |

::: warning 自定义实现要补方法
如果你自己实现了 `IClusterComponent`、`IDiscoveryComponent` 或 `IComponentHandler`，框架接口变化后你的实现会编译不过。按报错补上对应方法即可。
:::

## 升级步骤建议

按这个顺序做，每一步都能编译通过：

1. **先升 Go 版本**到 1.26，避免后面被工具链问题干扰
2. **替换组件 import 路径**（第二节），`go mod tidy`；组件版本对齐到 v1.8.2
3. **改用 Builder 入口**（第一节），这一步工作量最大
4. **改造组件基类与生命周期**（`ComponentBase` / `SetApp` / `OnRunning`）
5. **改造前端接入**（`pomelo.NewGate` / `Gate.Command()` / `SetNewAgentFunc` / `AgentActor`）
6. **处理返回码与错误模型**（`RequestRemote` 返回 error、`Call*` 返回 int32、`SetActorOptions`）
7. **清理旧配置与旧 API**（`rpc_address`、`Recycle()`、`LastAt` 内部字段等）
8. **对齐协议层签名**（第五节），只在自定义了路由函数时才需要
9. **跑一遍示例**验证：先跑 `demo_chat`（不依赖外部服务），再跑 `demo_gorm`，最后跑 `demo_cluster`

::: tip 编译器是你的朋友
除了「入口写法改了」这一类，其余大部分变更（改名、删函数、接口扩展）都会直接编译报错。**先让代码编过**，再处理运行时行为差异。
:::

## 相关

- 各组件的最新用法见[内置组件](/core/cron)
- 示例项目的当前结构见[示例](/examples/demo-chat)
- 遇到协议层问题见 [Pomelo 协议规范](/advanced/pomelo-protocol)
- 完整变更记录见[更新日志](/advanced/changelog)
