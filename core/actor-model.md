# Actor 模型

Cherry 的 Actor 模型建立在 Goroutine 之上：每个 Actor 独占一个 goroutine，天然串行地处理自己的消息。这让业务逻辑可以放心地读写 Actor 内部状态，不需要加锁。

## 核心特性

- 每个 Actor 独立运行在一个 goroutine 中，所有逻辑**串行处理**，Actor 内部状态无需加锁
- Actor 可以创建多个子 Actor（ChildActor），**每个子 Actor 也有自己独立的 goroutine**（与父 Actor、兄弟 Actor 并发）
- 依托 Goroutine 的轻量特性，单个节点可以创建成千上万个 Actor
- 通过集群组件与发现服务，支持跨节点 Actor 通信

## 消息队列

每个 Actor 有 **三条消息队列** 和一条独立的定时器通路，各自 FIFO 消费；`select` 循环按到达顺序串行处理：

| 通路 | 队列名 | 用途 |
|------|--------|------|
| 本地消息 | `local` | 接收本节点投递的消息，如客户端请求经路由后的 `PostLocal` |
| 远程消息 | `remote` | 接收 Actor 之间的 `Call` / `CallWait` / `CallType`（`PostRemote`） |
| 事件消息 | `event` | 订阅/发布模式的事件通知 |
| 定时器 | — | 定时回调，走独立的 `timer` 通道 |

::: tip 一个重要细节
同一个节点内 Actor 之间的 `Call` / `CallWait` 也走 **remote** 队列，而不是 local。只有 `PostLocal`（以及客户端消息经 `LocalDataRoute`）才走 local 队列。
:::

Actor 在 `InitState` 阶段（`OnInit` 返回前）收到消息不会丢失：消息会先入队，等 `OnInit` 返回后再开始处理。处于 `StopState` 的 Actor 会拒绝新消息（投递返回 `ActorStopped` 状态码）。

## Actor 接口

### 生命周期与路由回调

实现 `IActorHandler` 定义一个 Actor：

```go
type IActorHandler interface {
	IActorInvokeError
	AliasID() string                                   // Actor 注册使用的 ID
	OnInit()                                           // 消息循环开始前调用一次，在这里注册处理方法
	OnStop()                                           // goroutine 退出前调用一次，释放资源
	OnLocalReceived(m *Message) (next, invoke bool)    // 本地消息到达时的路由钩子
	OnRemoteReceived(m *Message) (next, invoke bool)   // 远程消息到达时的路由钩子
	OnFindChild(m *Message) (IActor, bool)             // 从消息的 Target 路径解析（或动态创建）子 Actor
}
```

生命周期顺序：`AliasID()` → `OnInit()` → [消息循环] → `OnStop()`。`OnInit` 中发生 panic 会被捕获并打印错误，Actor 直接进入停止流程（`OnStop` 仍会被调用）。

### OnLocalReceived / OnRemoteReceived 的返回值

这两个回调返回两个 bool，含义是 **`(next, invoke)`**：

| 返回值 | 含义 |
|--------|------|
| `invoke = true` | 在本 Actor 上**立即调用**消息注册的处理函数 |
| `next = true` | 继续往下走 —— 根据消息的 Target 路径决定是否转发给子 Actor |

框架里的处理流程（`net/actor/actor.go`）：

```go
next, invoke := p.handler.OnLocalReceived(m)
if invoke {
	p.localMail.invoke(m)
}
if !next {
	return // 处理器已消费或自行路由，不再继续
}

// 默认路由：目标路径带 childID 且当前是父 Actor → 转发/创建子 Actor；否则由自己处理
```

`Base` 的默认实现是 `(true, false)`：不由路由钩子立即调用，而是继续走后续的默认路由（目标不是子 Actor 时由本 Actor 的 mailbox 处理；目标是子路径时转发/创建子 Actor）。如果覆写返回 `(false, true)`，表示「由本 Actor 自己处理，不再往下转发」。

### 编写一个 Actor

嵌入 `cactor.Base`（在 `net/actor/actor_base.go`）可以只实现需要的方法：

```go
import (
	cactor "github.com/cherry-game/cherry/net/actor"
	cfacade "github.com/cherry-game/cherry/facade"
)

type actorRoom struct {
	cactor.Base
	userMap map[int64]*User // 只被本 Actor 的 goroutine 访问，无需加锁
}

// AliasID 决定 Actor 路径：<节点id>.<aliasID>，例如 room-1.room
func (p *actorRoom) AliasID() string {
	return "room"
}

func (p *actorRoom) OnInit() {
	p.userMap = make(map[int64]*User)

	// 客户端消息走 Local 队列：处理函数签名为 func(session *cproto.Session, req *T)
	p.Local().Register("login", p.login)
	p.Local().Register("syncMessage", p.syncMessage)

	// 被 Call / CallWait 调用走 Remote 队列：处理函数签名为 func(req *T)（可无参）
	p.Remote().Register("exit", p.exit)
}

func (p *actorRoom) OnLocalReceived(_ *cfacade.Message) (bool, bool) {
	return false, true
}
```

`cactor.Base` 内嵌了 `*Actor`，提供 `Local()` / `Remote()` / `Event()` / `Timer()` / `Child()` / `PathString()` / `LastAt()` / `Call` / `CallWait` / `CallType` / `PostLocal` / `PostRemote` / `PostEvent` / `Exit` 等全部能力，并默认实现了 invoke 错误回调（只打日志）。`AliasID()` 必须由业务覆写。

### 注册 Actor

```go
app := cherry.Configure(path, "room-1", true, cherry.Standalone)
app.AddActors(&actorRoom{})
app.Startup()
```

`AddActors` 只是登记 handler，真正的 Actor 在启动阶段由 `actor_component` 的 `OnAfterInit()` 创建（在自定义组件的 `OnAfterInit()` 之后）。业务组件如需使用 `AddActors` 注册的 Actor，请放到 `OnRunning()` 或 OnStartup 回调里。

Actor 的访问路径由「节点 id + AliasID」组成：

```
room-1.room          // 节点 room-1 上的 room actor
10001.player          // 节点 10001 上的 player actor
```

路径中的 `nodeID` 留空（如 `.room`）表示本节点。

## Actor 生命周期与管理

### 状态机

`net/actor` 中每个 Actor 有四个状态常量（`actor.go`）：

| 状态 | 值 | 说明 |
|------|----|------|
| `InitState` | 0 | 初始状态，`OnInit()` 执行中；**允许消息入队**，但消息循环在 `OnInit` 返回后才启动，不会提前处理 |
| `WorkerState` | 1 | `OnInit` 返回后进入正常工作状态，串行处理 local / remote / event / timer 队列 |
| `FreeState` | 2 | 保留常量，当前未使用 |
| `StopState` | 3 | 调用 `Exit()` 后进入；**拒绝新消息**（投递返回 `ActorStopped`），但会把已入队的消息处理完后退出 |

状态流转：`InitState → WorkerState → StopState`。

### 创建与销毁

| 方式 | 说明 |
|------|------|
| `app.AddActors(handlers...)` | 登记 handler；由 `actor_component` 的 `OnAfterInit()` 统一调用 `CreateActor(AliasID(), handler)` 创建（在业务组件 `OnAfterInit()` 之后） |
| `app.ActorSystem().CreateActor(id, handler)` | 运行期动态创建根 Actor，返回 `(cfacade.IActor, int32)`（0 为 `OK`） |
| `p.Child().Create(id, handler)` | 父 Actor 创建子 Actor（同样返回 `(IActor, int32)`） |

- `CreateActor` 是**异步**的：`go actor.run()` 启动 goroutine，不等待 `OnInit` 返回；同一 id 已存在时直接返回已有 Actor（幂等，不重复创建）
- `id` 为空返回 `ActorIDIsNil`；Actor 系统已经停止时返回 `ActorSystemStopped`
- Actor 的 `ActorID()`：根 Actor 返回 `ActorID` 路径段；子 Actor 返回 `ChildID`
- 业务组件的 `OnAfterInit` 执行时，`AddActors` 的 Actor 尚未创建（`OnInit` 更未完成），需要访问它们请放到 `OnRunning()` 或 OnStartup 回调
- `ActorSystem().GetIActor(id)` 按 actorID 查找已创建的根 Actor

### 运行循环与停止

```text
go actor.run()
  ├─ OnInit()                   panic 被 recover → 记录错误并置为 StopState（不进入消息循环）
  ├─ WorkerState
  ├─ loop(): select local / remote / event / timer / close
  ├─ Exit() 投递 close 信号（非阻塞、幂等）→ StopState
  │     └─ 队列中已有消息/事件继续处理完（队列均空时退出循环）
  └─ onStop()
        ├─ 父 Actor：从 ActorSystem 移除自己，并 Exit 所有子 Actor
        ├─ 子 Actor：从父 Actor 的子列表中移除自己
        ├─ handler.OnStop()
        ├─ timer.RemoveAll() / event 取消订阅 / mailbox 清理
```

- `Exit()` 只是投递停止信号：非阻塞、幂等；`StopState` 后新消息投递失败（`ActorStopped`），但已在队列中的消息仍会被处理（优雅排空）
- 每次处理 local / remote / event 消息都会更新 `LastAt()`（毫秒时间戳，可由其它 Actor 读取）
- Actor 系统停止（`actor_component.OnStop` → `System.Stop()`）：先拒绝新的根 Actor 创建，停止全局时间轮，向所有根 Actor 发 `Exit()` 并等待全部 Actor goroutine 退出；父 Actor 退出时会级联停止子 Actor
- 系统关闭顺序里 `actor_component` 在业务组件之前停止，因此业务组件 `OnStop` 释放数据库/连接时 Actor 已经全部退出（详见[组件与 Actor 生命周期](/core/lifecycle)）

### 管理 API 一览

`app.ActorSystem()` 返回 `cfacade.IActorSystem`：

| 方法 | 说明 |
|------|------|
| `CreateActor(id, handler) (IActor, int32)` | 创建根 Actor（异步运行，已存在则返回现有实例） |
| `GetIActor(id) (IActor, bool)` | 按 ID 查找根 Actor |
| `PostLocal(m *Message) int32` / `PostRemote(m *Message) int32` | 投递消息到本地 / 远程队列 |
| `PostEvent(data IEventData)` | 广播事件给订阅者（不重放给晚创建的 Actor） |
| `Call(source, target, funcName, arg) int32` | 异步调用（同节点走 remote 队列，跨节点经集群） |
| `CallWait(source, target, funcName, arg, reply) int32` | 同步调用并等待回复 |
| `CallType(nodeType, actorID, funcName, arg) int32` | 调用某节点类型随机节点上的 Actor |

## 消息通路与注册

`Local()` / `Remote()` / `Event()` / `Timer()` / `Child()` 是 Actor 的门面访问器。

### Local — 本地消息

处理客户端经路由投递的请求，处理函数签名固定为 `(session, req)`，框架会把消息里的 `Session` 快照和反序列化后的参数注入：

```go
p.Local().Register("login", p.login)       // func (p *actorRoom) login(session *cproto.Session, req *LoginRequest)
p.Local().Register("syncMessage", p.syncMessage)

p.Local().Unregister("login")              // 解除注册
```

### Remote — 远程调用

处理其它 Actor 的 `Call` / `CallWait` / `CallType`，处理函数可声明 0 或 1 个参数：

```go
p.Remote().Register("exit", p.exit)         // func (p *actorRoom) exit(req *Int64)
p.Remote().Register("ping", p.ping)         // func (p *actorRoom) ping()
```

远程处理函数的返回值约定：

| 返回 | 含义 |
|------|------|
| 无返回值 | 返回 `OK` |
| `int32` | 作为状态码返回（`cherryCode`） |
| `(data, int32)` | `data` 序列化后作为应答 payload，`int32` 作为状态码 |

### Event — 事件订阅

```go
p.Event().Register("eventName", p.onEvent)
p.Event().Registers([]string{"evtA", "evtB"}, p.onEvent)
p.Event().Unregister("eventName")
```

事件的载荷实现 `IEventData`：

```go
type IEventData interface {
	Name() string    // 事件名，用于订阅匹配
	UniqueID() int64 // 去重标识，相同 ID 视为同一次事件
}
```

用 `app.ActorSystem().PostEvent(data)` 或 Actor 上的 `p.PostEvent(data)` 广播。事件回调签名是 `func(data cfacade.IEventData)`。

### invoke 错误回调

`IActorInvokeError` 定义了本地/远程/事件处理失败时的回调，默认实现只记录日志，业务可覆写：

```go
type IActorInvokeError interface {
	OnLocalInvokeError(m *cfacade.Message, err error)
	OnRemoteInvokeError(m *cfacade.Message, err error)
	OnEventInvokeError(data cfacade.IEventData, err error)
}
```

传入的 `err` 是 `cherryError` 的类型化错误或常量错误：

| 错误 | 匹配方式 | 含义 |
|------|---------|------|
| `cherryError.ActorInvokeFuncNotFound` | `errors.Is` | 没有注册对应处理函数 / 事件 |
| `*cherryError.ActorInvokePanicError` | `errors.As` | 处理函数发生 panic（`Value` 为恢复值） |
| `*cherryError.ActorInvokeEncodeArgsError` | `errors.As` | 参数解码失败、参数越界或类型不符 |
| `*cherryError.ActorInvokeAppNilError` | `errors.As` | 处理函数执行时 Application 为 nil |

::: tip 远程调用快速失败
远程处理函数不存在时，框架会先把 `RPCRemoteExecuteError` 回复给同步调用方（而不是让 `CallWait` 等到超时），然后再触发 `OnRemoteInvokeError`；处理函数 panic 时也会回 `RPCRemoteExecuteError`。
:::

## 调用其它 Actor

```go
// 异步调用，不等结果
code := actor.Call(targetPath, "funcName", arg)

// 同步调用，等待结果（默认超时 3 秒）
var reply SomeType
code := actor.CallWait(targetPath, "funcName", arg, &reply)

// 调用某个节点类型上随机一个 Actor（需要集群组件）
code := actor.CallType("game", "player", "funcName", arg)
```

返回值和 `ActorSystem` 的 `Call` / `CallWait` / `CallType` 一样，都是框架状态码（`cherryCode`，`int32`），不是业务错误码；`0` 表示 `ccode.OK`。`Call` 在目标节点不可达时返回 `ActorPublishRemoteError` 等状态码；`CallWait` 超时返回 `ActorCallTimeout`（33），目标不存在 / 处理失败返回对应码。

### 超时与 Actor 系统选项

Actor 系统的可调参数可以在 `Startup()` 之前通过 `app.SetActorOptions(...)` 设置（`cactor.Option`）：

| 选项 | 默认值 | 说明 |
|------|--------|------|
| `cactor.WithCallTimeout(d)` | 3 秒 | `CallWait` 等待应答的超时 |
| `cactor.WithArrivalTimeout(ms)` | 100（毫秒） | 消息从构造到开始处理超过该值打告警日志 |
| `cactor.WithExecutionTimeout(ms)` | 100（毫秒） | 处理函数执行超过该值打告警日志 |
| `cactor.WithTimerTick(d)` | 10ms（`ctimeWheel.DefaultTick`） | 时间轮 tick，小于最小值时按最小值处理；仅在系统启动前生效 |
| `cactor.WithTimerHint(n)` | 1024 | 时间轮节点表预分配提示；仅在系统启动前生效 |

```go
app.SetActorOptions(
	cactor.WithCallTimeout(5*time.Second),
	cactor.WithExecutionTimeout(200),
)
```

::: warning 只能启动前设置
`SetActorOptions` 在 `Startup()` 之后调用会被忽略并打印错误；运行期没有 `SetCallTimeout` 之类的方法。到达/执行超时只是告警阈值，不会中断处理函数。
:::

## 子 Actor

父 Actor 可以创建子 Actor。**每个子 Actor 运行在独立的 goroutine 上**，与父 Actor、兄弟 Actor 并发执行；父子或兄弟之间共享的数据需要显式同步，或者通过消息传递。子 Actor 的 `OnInit`/消息处理/`OnStop` 在自己的 goroutine 上串行执行。

```go
type IActorChild interface {
	Create(id string, handler IActorHandler) (IActor, int32) // 创建子 Actor，返回 cherryCode 状态码
	Get(id string) (IActor, bool)
	Remove(id string)
	Each(fn func(i IActor))
	Call(childID, funcName string, arg any) int32
	CallWait(childID, funcName string, arg, reply any) int32
}
```

典型用法——父 Actor 用 `Child().Create` 创建子 Actor，并在 `OnFindChild` 中按需创建：

```go
type ActorPlayers struct {
	cactor.Base
}

func (p *ActorPlayers) AliasID() string { return "player" }

func (p *ActorPlayers) OnFindChild(m *cfacade.Message) (cfacade.IActor, bool) {
	childID := m.TargetPath().ChildID
	child, errCode := p.Child().Create(childID, &ActorPlayer{uid: childID})
	if ccode.IsFail(errCode) {
		return nil, false
	}
	return child, true
}
```

限制与约定：

- 只有父 Actor 能创建子 Actor；**子 Actor 不能再创建孙 Actor**（`Create` 返回 `ActorForbiddenCreateChild`，42 号状态码）
- 子 Actor **不能同步调用父 Actor**（`CallWait` 返回 `ActorChildCallParent`，38 号状态码）；可以调用兄弟子 Actor 或其它 Actor，也可以用 `Call` 异步通知父 Actor
- 默认情况下父 Actor 会把收到的消息按路径转发给子 Actor（未找到时调用父 Actor 的 `OnFindChild`）。覆写 `OnLocalReceived` / `OnRemoteReceived` 返回 `(false, true)` 可以阻止继续转发
- 父 Actor 退出时会停止其全部子 Actor

## 定时器

Actor 的定时器回调经过队列回到 Actor 自己的 goroutine 执行，所以回调里可以安全访问 Actor 内部状态。

```go
type ITimer interface {
	New(d time.Duration, fn func()) ITimerHandle                        // 创建周期定时器，不启动
	NewOnce(d time.Duration, fn func()) ITimerHandle                    // 创建一次性定时器，不启动
	Add(d time.Duration, fn func()) ITimerHandle                        // 创建并启动周期定时器
	AddOnce(d time.Duration, fn func()) ITimerHandle                    // 创建并启动一次性定时器
	AddFixedHour(hour, minute, second int, fn func()) ITimerHandle      // 每天固定时刻
	AddFixedMinute(minute, second int, fn func()) ITimerHandle          // 每小时固定时刻
	AddSchedule(s ITimerSchedule, fn func()) ITimerHandle               // 自定义调度
	Remove(id uint64)
	RemoveAll()
}

type ITimerHandle interface {
	ID() uint64
	Start()                          // 启动或重新开始
	Stop()                           // 停止（立即生效，不再触发新的回调）
	IsOnce() bool
	IsRunning() bool
	SetNext(fn func() time.Duration) // 替换下次触发间隔；返回 <= 0 停止
}
```

`delay` 小于时间轮最小 tick 或 `fn == nil` 时创建失败并打印 warning（返回 nil）。定时器回调中的 panic 会被捕获并记录日志，不会影响 Actor 继续运行。Actor 退出时会清理全部定时器。

## 退出 Actor

```go
actor.Exit() // 非阻塞、幂等
```

`Exit` 只是投递停止信号：Actor 进入 `StopState` 后不再接收新消息，但会把已入队的消息处理完，再执行 `OnStop()` 并退出循环。
