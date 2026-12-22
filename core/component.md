# 组件管理

Cherry 用「组件」来组织和扩展框架能力。所有功能——集群通信、发现服务、Actor 系统、日志、数据库、HTTP 服务——都是组件。你的业务代码只需要把组件注册进去，框架会统一管理它们的生命周期。

::: tip 组件的定位
**组件是进程生命周期编排单元**：负责启动/停止阶段的装配、初始化与资源释放，不承载运行期业务状态；运行期状态与行为交给 [Actor 模型](/core/actor-model)。完整的启动/关闭时序、并发契约与速查见[组件与 Actor 生命周期](/core/lifecycle)。
:::

## 为什么用组件

- **统一生命周期**：框架负责在正确的时机调用 `SetApp` / `Init` / `OnAfterInit` / `OnRunning` / `OnStop`，你不用自己维护启动顺序
- **按需组合**：单机模式只注册需要的组件，集群模式加上集群和发现组件
- **易于扩展**：实现 `IComponentHandler` 接口（或嵌入 `ComponentBase`）即可接入框架，也能和框架自带组件互相依赖

## 组件接口

接口定义在 `facade/component.go`：

```go
type IComponent interface {
	Name() string      // 组件在 Application 内的唯一名称
	App() IApplication // 所属的 Application
}

type IComponentHandler interface {
	IComponent
	SetApp(app IApplication) // 注入 Application 引用
	Init()                   // 初始化内部状态
	OnAfterInit()            // 所有组件的 Init 都执行完后调用
	OnRunning()              // 应用进入 Running 状态后调用
	OnBeforeStop()           // 关闭流程开始前调用
	OnStop()                 // 释放资源
}
```

## 生命周期

```
启动：SetApp → Init → OnAfterInit → OnRunning
关闭：OnBeforeStop → OnStop
```

| 阶段 | 时机 | 适合做什么 |
|------|------|-----------|
| `SetApp(app)` | 最先调用，按组件编排顺序 | 拿到 `App()` 引用；Actor 系统的时间轮在此阶段启动 |
| `Init()` | 按组件编排顺序依次执行 | 初始化自己的状态、连接、监听配置 |
| `OnAfterInit()` | **所有**组件 `Init` 完成后 | 通过 `App().Find(name)` 访问其它自定义组件 |
| `OnRunning()` | 所有 `OnAfterInit` 和启动回调执行完、应用进入 Running 状态后；在主 goroutine 上调用 | 启动后台协程 / 定时器 / 连接器监听（不要长时间阻塞） |
| `OnBeforeStop()` | 收到退出信号或调用 `Shutdown()` 后 | 停止接收新请求、flush 待写数据 |
| `OnStop()` | 所有 `OnBeforeStop` 执行完，**逆序** | 关闭连接、释放资源 |

::: tip 关键区别
`Init()` 里不要依赖别的组件的初始化结果——此时它们可能还没初始化。需要跨组件协作就放到 `OnAfterInit()`。`OnBeforeStop` / `OnStop` 内的 panic 会被框架捕获并记录日志，不影响其它组件的清理。
:::

组件按编排顺序初始化、按编排顺序的**反向**关闭，所以依赖方要先注册，被依赖方后注册。

::: warning 运行期并发契约
生命周期回调（`SetApp` / `Init` / `OnAfterInit` / `OnRunning` / `OnBeforeStop` / `OnStop`）在**主协程串行执行**；组件的导出方法可能被任意 Actor、连接器或后台 goroutine 调用——组件需要自行保证运行期方法的并发安全，或明确只允许在初始化阶段调用。`Discovery` 的读接口返回只读成员快照，不能修改返回的 member 或其 `Settings` map。
:::

### 启动与关闭流程图

```
AppBuilder.Startup()
  └─ Application.Startup()
       ├─ SetApp      （cluster → discovery → 自定义 → actor → connectors）
       ├─ Init        （同上顺序）
       ├─ OnAfterInit （同上顺序；actor 组件在此创建 AddActors 的 Actor）
       ├─ onStartupFn （前端在此调用 netParser.Load()）
       ├─ running = true
       ├─ OnRunning   （同上顺序；连接器开始监听、discovery 启动心跳/注册）
       └─ 阻塞等待退出信号 / Shutdown()

退出信号 / Application.Shutdown()
  ├─ onShutdownFn 回调（panic 逐个捕获）
  ├─ OnBeforeStop （connectors → actor → 业务组件正序 → discovery → cluster）
  └─ OnStop       （connectors → actor → 业务组件正序 → discovery → cluster）
```

- `Application` 生命周期状态：`Init → Starting → Running → Stopping → Stopped`；`Running()` 仅在 Running 状态返回 true
- `Startup()` 不吞启动期 panic（组件 `Init` / `OnAfterInit` / `OnRunning` 的 panic 会按 Go 默认方式抛出）；关闭阶段的 `onShutdownFn` / `OnBeforeStop` / `OnStop` 的 panic 会被捕获并记录日志
- `Shutdown()` 只投递停止信号、不阻塞，重复调用忽略；约定由单 goroutine 调用
- `OnRunning()` 在主协程上调用，必须保持非阻塞（启动 goroutine / 定时器 / 监听即可）
- nats 发现模式的 client 在 `OnRunning` 阶段才开始注册，**`Init` / `OnAfterInit` 中不要做跨节点 RPC**；详见[组件与 Actor 生命周期](/core/lifecycle)

## 编写自定义组件

嵌入 `facade.ComponentBase` 可以只覆写关心的方法，其余走空实现（`Name()` 必须自己实现，基类默认会 panic）：

```go
import (
	"github.com/cherry-game/cherry"
	cfacade "github.com/cherry-game/cherry/facade"
)

type MyComponent struct {
	cfacade.ComponentBase
	counter int
	stopCh  chan struct{}
}

// Name 返回组件唯一名称
func (p *MyComponent) Name() string {
	return "my_component"
}

func (p *MyComponent) Init() {
	p.counter = 0
	p.stopCh = make(chan struct{})
}

func (p *MyComponent) OnAfterInit() {
	// 此时所有组件的 Init 都已完成，可以安全地取其它自定义组件
	other, ok := p.App().Find("some_component").(*SomeComponent)
	if !ok {
		return
	}
	_ = other
}

func (p *MyComponent) OnRunning() {
	// 应用已进入运行状态：适合启动后台协程、定时器（不要阻塞）
	go p.loop()
}

func (p *MyComponent) OnStop() {
	// 释放资源、通知后台协程退出
	close(p.stopCh)
}
```

## 注册到框架

组件通过 `app.Register(...)` 注册，必须在 `Startup()` 之前调用（`Startup()` 之后的调用会被忽略并在日志中报错）：

```go
func main() {
	app := cherry.Configure(
		"./config/profile.json", // profile 配置文件路径
		"game-1",                // 节点 id
		false,                   // 是否前端节点（true 才能使用 connector）
		cherry.Standalone,       // 节点模式
	)

	app.Register(
		&MyComponent{},
		cherryCron.New(),        // 也可以一次注册多个
	)

	app.Startup()
}
```

组件名必须在整个 Application 内唯一（内置组件、自定义组件、parser 连接器之间都不能重名），重名会在启动编排阶段直接 panic；组件 `Name()` 为空也会被拒绝。

## 运行模式

| 模式 | 常量 | 说明 |
|------|------|------|
| 集群模式 | `cherry.Cluster` | 框架自动配置集群组件和发现服务组件，支持跨节点通信 |
| 单机模式 | `cherry.Standalone` | 不配置集群与发现组件，适合单进程开发调试 |

```go
// 集群模式：框架自动配置 cluster_component 与 discovery
app := cherry.Configure(path, "game-1", false, cherry.Cluster)

// 单机模式：只装配 Actor 系统和自定义组件
app := cherry.Configure(path, "room-1", true, cherry.Standalone)
```

::: warning 启动编排顺序（v1.8.x）
`AppBuilder.Startup()` 按固定顺序编排组件，`Application` 按编排好的列表执行：

1. `cluster_component`（仅集群模式）
2. 发现组件（仅集群模式，按 `cluster.discovery.mode` 创建）
3. 你通过 `app.Register()` 注册的自定义组件（按注册顺序）
4. `actor_component`（Actor 系统，负责在 `OnAfterInit` 中创建 `AddActors` 注册的 Actor）
5. parser 连接器（`netParser.Connectors()`，如果有前端解析器）

关闭时顺序相反：连接器 → Actor 系统 → 自定义组件 → 发现组件 → 集群组件。

`SetApp → Init → OnAfterInit` 都按上面的顺序执行；随后执行 `OnStartup` 回调（前端在此调用 `netParser.Load()`），应用进入 Running 状态后再执行所有组件的 `OnRunning()`。
:::

## 入口

框架提供两层入口，常用的是第一个：

| 入口 | 返回 | 说明 |
|------|------|------|
| `cherry.Configure(profileFilePath, nodeID, isFrontend, mode)` | `*AppBuilder` | 推荐。既提供 `Application` 的 `Register` / `Find` 等方法，又负责编排组件与提供 `AddActors` / `SetNetParser` / `SetActorOptions` 等配置 |
| `cherry.ConfigureNode(node, isFrontend, mode)` | `*AppBuilder` | 直接传入已构造好的 `INode` |
| `cherry.NewApp(...)` / `cherry.NewAppNode(...)` | `*Application` | 不经过 `AppBuilder` 的直接入口（如测试、嵌入场景），不会自动编排组件 |

`AppBuilder` 匿名嵌入 `Application` 值，`Register`、`Find`、`Startup` 等方法直接提升。业务代码统一用 `Configure`。

## 查找组件

```go
comp := app.Find("gorm_component")        // 按名称查找，返回 IComponent
db, ok := comp.(*cherryGORM.Component)    // 断言成具体类型
```

::: warning Find / All / Remove 只面向自定义组件
`app.Find(name)` 只在通过 `app.Register()` 注册的自定义组件里查找；内置组件（集群、发现、Actor 系统、连接器）不会被返回。`All()` 返回自定义组件的拷贝，`Remove()` 仅允许在 `Startup()` 之前移除自定义组件。
:::

框架内置的组件都导出了名称常量，建议用常量而不是字面量：

```go
app.Find(cherryGORM.Name)      // "gorm_component"
app.Find(cherryMongo.Name)     // "mongo_component"
app.Find(cherryDataConfig.Name) // "data_config_component"
```

## 框架内置组件

| 组件 | 名称常量 | 用途 |
|------|---------|------|
| [cron](/core/cron) | `cron_component` | 定时任务 |
| [data-config](/core/data-config) | `data_config_component` | 策划配表读取与热更新 |
| [gin](/core/gin) | `gin_component_<name>` | HTTP 服务 |
| [gorm](/core/gorm) | `gorm_component` | 多实例 MySQL 管理 |
| [mongo](/core/mongo) | `mongo_component` | 多实例 MongoDB 管理 |
| [gops](/core/gops) | `gops_component` | Go 进程运行时诊断 |
| [etcd](/core/etcd) | `discovery` | etcd 发现服务后端 |

框架自动注册的组件/连接器名称：

| 名称 | 说明 |
|------|------|
| `cluster_component` | 集群通信（集群模式） |
| `discovery` | 发现服务（内置 `default` / `nats` 模式，或注册的 etcd 组件） |
| `actor_component` | Actor 系统 |
| `tcp_connector` / `websocket_connector` | 连接器 |
