# 单节点聊天室

用 Cherry 引擎构建一个多人聊天室。这是**最精简的入门示例**，只涉及一个节点、一个业务 Actor，不需要任何外部中间件。

- 客户端：H5 页面，使用 `pomelo-client` SDK
- 连接类型：WebSocket
- 序列化：JSON（默认是 protobuf，这里为了网页调试方便改成 JSON）
- 运行模式：Standalone（单节点）

整个服务端只有 **3 个文件**。

## 要求

- Go >= 1.26
- cherry v1.8.x、components v1.8.x

## 获取代码

```bash
git clone https://github.com/cherry-game/examples.git
cd examples
```

## 启动

```bash
cd demo_chat/room
go run .
```

::: warning 必须在 demo_chat/room 目录下启动
配置路径（`../../config/demo-chat.json`）和静态文件路径（`../static/`）都是**相对进程工作目录**的。在仓库根目录直接 `go run ./demo_chat/room` 会找不到配置文件。
:::

启动成功后终端会输出：

```
Websocket connector listening at Address :34590
```

服务监听两个端口：

| 端口 | 协议 | 用途 |
|------|------|------|
| `:34590` | WebSocket | 客户端连接 |
| `:8081` | HTTP | 托管 H5 静态页面 |

## 测试

用浏览器打开**两个** `http://127.0.0.1:8081/` 页面，分别输入昵称登录，然后在文本框输入内容点 `send`，两个页面都会收到广播。

## 用 IDE 调试

- **GoLand**：打开 `demo_chat/room/main.go`，直接点 `Debug`
- **VS Code**：左侧栏 `运行和调试`，选择 `demo-chat`，点绿色三角

## 代码结构

```
demo_chat/
├── room/
│   ├── main.go       入口：创建应用、Gate、注册解析器与 Actor
│   ├── actor_room.go 房间 Actor：维护用户列表、广播消息
│   └── protocol.go   消息结构定义
└── static/
    └── index.html    H5 客户端
```

## 一条消息的完整旅程

以客户端发一条聊天内容为例，理解这张图就理解了 Cherry 的主干：

```
浏览器                     Gate(协议前端)                   房间 Actor (room)
  │                             │                              │
  │── ws 连接 ─────────────────▶│  建 Agent + 独立 Agent Actor │
  │                             │  (actorID = sid, 路径 room-1.<sid>)
  │                             │                              │
  │── request room.room.login ─▶│                              │
  │                             │── onDataRoute 路由 ──────────▶│ login()
  │                             │                              │  分配 uid
  │                             │                              │  Bind 到 Agent
  │◀──────── response ──────────│◀─────────────────────────────│
  │                             │                              │
  │── notify room.room.syncMessage ─▶│                          │
  │                             │── onDataRoute 路由 ──────────▶│ syncMessage()
  │                             │                              │  扣余额
  │◀── push onMessage ──────────│◀──── broadcast 给所有人 ──────│
  │◀── push onBalance ──────────│◀──── 只回给发消息的人 ────────│
  │                             │                              │
  │── 断开连接 ─────────────────▶│  Agent 关闭 → 触发 onClose   │
  │                             │  自投递 closeAgent → Exit()  │
```

注意几个关键点：

1. **每条客户端连接对应一个独立的 Agent Actor**（v1.8.x 起）。`pomelo.Gate` 不再是 Actor，也不再存在旧版 `room-1.user.<sid>` 这样的子 Actor；连接 Actor 的 actorID 是 `sid`，路径是 `room-1.<sid>`。
2. **消息先到 Gate，再被路由到业务 Actor**。Gate 不处理业务，只负责编解码和分发。
3. **连接关闭后，连接 Actor 的退出由业务负责**：在 `SetNewAgentFunc` 的工厂函数里注册 `Agent.AddOnClose`，断线时向 Actor 自投递消息，由 Actor 串行清理并调用 `Exit()`。
4. **响应和推送是两回事**，见下面[Response 与 Push](#response-与-push)一节。

## 协议一览

客户端与服务端之间只有这几个消息，全部定义在 `room/protocol.go`：

| 方向 | 名字 | 类型 | 说明 |
|------|------|------|------|
| C → S | `room.room.login` | request | 登录，携带昵称 |
| S → C | （login 的响应） | response | `{code: 0}` 表示成功 |
| C → S | `room.room.syncMessage` | notify | 发一条聊天消息 |
| S → C | `onNewUser` | push | 有人进入房间（广播） |
| S → C | `onMessage` | push | 聊天内容（广播） |
| S → C | `onBalance` | push | 余额变化，只发给发消息的人 |

::: tip 改协议就是改这里
`protocol.go` 里的结构体字段名（`json:"nickname"` 这些 tag）决定了客户端看到的数据格式。**改这里等于改客户端协议**，两边的改动必须同步。
:::

## 启动流程

```go
func main() {
	app := cherry.Configure(
		"../../config/demo-chat.json", // profile 配置路径
		"room-1",                      // nodeID     节点 id
		true,                          // isFrontend 前端节点才可用 connector
		cherry.Standalone,             // nodeMode   单节点模式
	)

	// 默认序列化是 protobuf，这里改用 json 方便网页调试
	app.SetSerializer(cserializer.NewJSON())

	// v1.8.x：调整 ActorSystem 的全局参数（可选，必须在 Startup 之前）
	app.SetActorOptions(
		cactor.WithCallTimeout(5*time.Second), // CallWait 等待回复的超时
		cactor.WithExecutionTimeout(200),      // 单条消息处理超过该毫秒数时打告警日志
	)

	// v1.8.x：创建 pomelo 前端（旧版 pomelo.NewActor("user") 已移除）
	gate := pomelo.NewGate(app)

	// 协议参数在 Gate.Load()（启动时自动调用）之前配置完成
	gate.Command().SetHeartbeat(60 * time.Second) // 心跳间隔，握手时下发给客户端
	gate.Command().SetWriteBacklog(64)            // 写缓冲积压的待发消息数量
	gate.Command().SetReadMaxPacketSize(1 << 20)  // 读包上限，默认 16MB
	gate.Command().SetWriteMaxPacketSize(1 << 20) // 写包上限，默认 16MB
	gate.Command().SetOnDataRoute(onDataRoute)    // 数据路由函数

	gate.AddConnector(cconnector.NewWS(":34590"))

	// 自定义“每连接 Actor”工厂：工厂函数在 agent.Run() 之前同步调用，
	// 是注册 Agent.AddOnClose 的正确时机
	gate.SetNewAgentFunc(func(agent *pomelo.Agent) cfacade.IActorHandler {
		return newAgentActor(agent)
	})

	app.SetNetParser(gate)

	app.AddActors(&actorRoom{})

	httpServerComponent(app) // 用 gin 组件托管 H5 静态页

	app.Startup()
}
```

`cherry.Configure` 四个参数是理解 Cherry 的起点：

| 参数 | 说明 |
|------|------|
| `path` | profile 配置文件路径（相对进程工作目录） |
| `nodeID` | 本节点唯一 id，框架靠它从 profile 里查出节点类型、地址、私有配置 |
| `isFrontend` | 是否前端节点。只有前端节点能挂 connector 接收客户端连接 |
| `nodeMode` | `cherry.Standalone` 或 `cherry.Cluster` |

::: tip 路径里的「.room」是什么意思
`p.Call(".room", "exit", req)` 的 `.room` 是 Actor 路径，**点号前面为空表示「本节点」**。

完整写法的路径是 `room-1.room`（`节点id.ActorID`）。用 `.room` 可以避免硬编码节点 id。
:::

## 消息路由

`onDataRoute` 决定客户端消息交给哪个 Actor。Pomelo 的 route 字符串是**三段式** `room.room.login`：

| 段 | 值 | 含义 |
|----|-----|------|
| 1 | `room` | nodeType，期望由哪种节点处理 |
| 2 | `room` | handleName，投给哪个 Actor |
| 3 | `login` | method，方法名 |

```go
func onDataRoute(agent *pomelo.Agent, route *pmessage.Route, msg *pmessage.Message) {
	// session 是「这一条消息的快照」，不是长连接的状态
	session := agent.NewSession(msg.ID)

	// 登录消息是唯一允许未绑定 uid 的消息
	if msg.Route == "room.room.login" {
		targetPath := cfacade.NewPath(agent.NodeID(), route.HandleName())
		pomelo.LocalDataRoute(agent, route, msg, targetPath)
		return
	}

	if !session.IsBind() {
		agent.ResponseCode(session, ccode.SessionUIDNotBind, true)
		return
	}

	// 两段式路径：给房间 Actor 本身，由它统一广播
	targetPath := cfacade.NewPath(agent.NodeID(), route.HandleName())
	pomelo.LocalDataRoute(agent, route, msg, targetPath)
}
```

路由的第三段（`login`）最终会作为 `message.FuncName`，匹配到 Actor 里注册的 `p.Local().Register("login", p.login)`。

::: tip session 是每消息新建的
每条消息都会通过 `agent.NewSession(msg.ID)` 新建一个 session 快照，里面带着这条连接的 `sid` / `uid` / `agentPath` 和连接上暂存的键值对。这样做的原因是连接的读写发生在多个 goroutine 上，每消息一份快照可以避免并发读写同一份数据。

也正因为如此，**从 v1.6.8 开始 `LocalDataRoute` 不再接收 session 参数**——由函数内部按 msg 构建。
:::

## 连接 Actor 与断线清理

`gate.SetNewAgentFunc` 返回的工厂创建了本示例的“每连接 Actor”：

```go
type agentActor struct {
	pomelo.AgentActor // 默认已注册 response / push / kick 三个下发 handler
}

func newAgentActor(agent *pomelo.Agent) *agentActor {
	a := &agentActor{
		AgentActor: *pomelo.NewAgentActor(agent),
	}
	// AddOnClose 只能在 agent 启动之前（工厂函数内）注册
	agent.AddOnClose(a.onClose)
	return a
}

func (p *agentActor) OnInit() {
	p.AgentActor.OnInit() // 保留默认的 response / push / kick
	p.Remote().Register("closeAgent", p.closeAgent)
}

// 运行在连接的写协程上：只做投递，不直接读写 Actor 字段
func (p *agentActor) onClose(_ *pomelo.Agent) {
	if ccode.IsFail(p.Call(p.PathString(), "closeAgent", nil)) {
		p.Exit()
	}
}

// 运行在本 Actor 的 goroutine 上：清理业务状态并退出
func (p *agentActor) closeAgent() {
	agent := p.Agent()
	if agent.IsBind() {
		p.Call(".room", "exit", &Int64{Value: agent.UID()})
	}
	p.Exit()
}
```

## 房间 Actor 详解

这是示例的业务核心，逐段看。

### 结构与 AliasID

```go
type actorRoom struct {
	cactor.Base
	userMap map[int64]*User // 只被本 Actor 的 goroutine 访问，无需加锁
}

type User struct {
	uid      cfacade.UID
	nickname string
	balance  int64 // 余额，每发一条消息扣 1
	message  int   // 已发送的消息数
}

// AliasID 决定 Actor 路径：room-1.room
func (p *actorRoom) AliasID() string {
	return "room"
}
```

### OnInit：注册处理函数与定时器

```go
func (p *actorRoom) OnInit() {
	p.userMap = make(map[int64]*User)

	// 客户端消息走 Local 队列：处理函数签名 func(session *cproto.Session, req *T)
	p.Local().Register("login", p.login)
	p.Local().Register("syncMessage", p.syncMessage)

	// 被 Call / CallWait 调用走 Remote 队列：处理函数签名 func(req *T)
	p.Remote().Register("exit", p.exit)

	// 每 60 秒输出一次在线人数（回调在本 Actor 的 goroutine 上执行）
	p.Timer().Add(60*time.Second, p.reportOnline)
}
```

处理函数签名的约定：

| 队列 | 签名 | 参数来源 |
|------|------|----------|
| Local | `func(session *cproto.Session, req *T)` | 第一个参数是会话快照，第二个是客户端参数结构体（框架按序列化器反序列化） |
| Remote | `func(req *T)` 或 `func()` | 调用方 `Call` / `CallWait` 传入的参数；可声明任意业务返回值（`(data, int32)` 或 `int32` 状态码） |

::: tip 两种队列来源不同
`Local()` 收的是客户端消息被路由过来的请求（`PostLocal`）；`Remote()` 收的是其它 Actor 用 `Call` / `CallWait` 调用的请求（`PostRemote`）。**即使是发给同一个节点的 Call，走的也是 Remote**。注册到错误的队列不会报错，只会「消息发出去了但没人处理」。
:::

### login：登录与绑定 uid

```go
func (p *actorRoom) login(session *cproto.Session, req *LoginRequest) {
	// 已经绑定过 uid 说明这条连接登录过了，避免重复建号
	if session.IsBind() {
		return
	}

	// 按 sid 找到这条连接对应的 Agent
	agent, found := pomelo.GetAgentWithSID(session.Sid)
	if !found {
		return
	}

	// 绑定 uid：之后 session.IsBind() 返回 true，也能按 uid 反查连接
	uid := newUID()
	agent.Bind(uid)

	p.userMap[uid] = &User{
		uid:      uid,
		nickname: req.Nickname,
		balance:  1000,
	}

	p.broadcast("onNewUser", &NewUserBroadcast{
		Content: fmt.Sprintf("user join: %+v", req),
	})

	agent.Response(session, &LoginResponse{})
}
```

**Agent 是什么**：一条客户端连接在服务端的代表，由 pomelo 的 `Gate` 创建并管理。可以理解成「能往回推消息、能踢人下线」的那一端。

| 方法 | 用途 |
|------|------|
| `pomelo.GetAgentWithSID(sid)` | 按连接 id 找 Agent |
| `pomelo.GetAgentWithUID(uid)` | 按绑定的 uid 找 Agent |
| `agent.Bind(uid)` | 把 uid 绑定到这条连接（返回旧 Agent 与 error，可用于顶号） |
| `agent.UID()` | 取绑定的 uid |
| `pomelo.Bind(sid, uid)` | 按 sid 绑定 uid 并返回同 uid 的旧连接（跨网关/顶号写法见多节点示例） |

### syncMessage：发消息与扣余额

```go
func (p *actorRoom) syncMessage(session *cproto.Session, req *SyncMessage) {
	user, found := p.userMap[session.Uid]
	if !found {
		clog.Errorf("user not found: %v", session.Uid)
		return
	}

	user.message++
	user.balance--

	// 广播给所有人
	p.broadcast("onMessage", req)

	// 余额只回给发消息的人自己，所以用 Push 而不是 broadcast
	agent, found := pomelo.GetAgentWithSID(session.Sid)
	if found {
		agent.Push("onBalance", &UserBalanceResponse{CurrentBalance: user.balance})
	}
}
```

这里能直接读 `session.Uid`，是因为 `login` 里已经 `Bind` 过。如果客户端没登录就发这条消息，`onDataRoute` 会先把它拦掉。

### broadcast：为什么遍历 uid 而不是存 Agent

```go
func (p *actorRoom) broadcast(route string, v interface{}) {
	for uid := range p.userMap {
		if agent, ok := pomelo.GetAgentWithUID(uid); ok {
			agent.Push(route, v)
		}
	}
}
```

::: tip 这里的设计考量
`userMap` 里存的是 uid 而不是 `*Agent`，每次广播时再用 uid 反查 Agent。

原因是**连接可能断开重连**，uid 到连接的映射由框架统一维护更可靠。直接缓存 Agent 指针的话，连接换了一条之后缓存就失效了。
:::

## Response 与 Push

这两个都往客户端发消息，区别很关键：

| | `Response` | `Push` |
|---|-----------|--------|
| 触发前提 | 客户端先发了 request | 不需要，服务端主动发 |
| 是否带 mid | 带，客户端能对上是哪次请求 | 不带 |
| 客户端接收方式 | 写在 `pomelo.request` 的回调里 | 用 `pomelo.on(事件名, fn)` 订阅 |
| 用途 | 应答某次请求 | 广播、状态变更通知 |

```go
// 应答这次请求（只发给请求方，带 mid）
agent.Response(session, &LoginResponse{})

// 主动推送（不带 mid，客户端按事件名订阅）
agent.Push("onBalance", &UserBalanceResponse{CurrentBalance: user.balance})
```

例子里的 `onNewUser`、`onMessage`、`onBalance` 都是 push，客户端这样订阅：

```js
pomelo.on("onNewUser", function (data) { /* 有人进入房间 */ });
pomelo.on("onMessage", function (data) { /* 收到聊天内容 */ });
pomelo.on("onBalance", function (data) { /* 余额变化 */ });
```

## 配置

配置文件在 `config/demo-chat.json`（下面是节选）：

```json
{
    "env": "chat",
    "debug": true,
    "include": ["include/logger.json"],

    "cluster": {
        "discovery": { "mode": "nats" },
        "nats": {
            "master_node_id": "chat-master",
            "address": "nats://127.0.0.1:4222"
        }
    },

    "node": {
        "master": [
            { "enabled": true, "node_id": "chat-master",
              "__settings__": { "ref_logger": "master_log" } }
        ],
        "room": [
            { "enabled": true, "node_id": "room-1", "address": ":34590",
              "__settings__": { "ref_logger": "room_log" } }
        ]
    }
}
```

启动时传入的 `room-1` 会被用来在 `node` 段中查找，匹配到 `room` 这一组，于是节点类型确定为 `room`。

::: tip Standalone 用不到 NATS
配置里虽然写了 `cluster.nats`，但 **Standalone 模式不会初始化集群组件**，所以不需要启动 NATS。这份配置可以直接复制到集群模式使用。
:::

## 这个示例简化了什么

入门示例刻意省略了一些生产环境必需的东西，迁移到实际项目时要注意：

| 简化点 | 实际项目应该 |
|--------|------------|
| `newUID` 用内存自增 | 用数据库自增、Redis `INCR` 或[雪花算法](/advanced/extend#雪花-id-—-extend-snowflake) |
| 用户数据只在内存 | 进程重启即丢失，应落库，见[接入数据库](/examples/demo-gorm) |
| 只有一个房间 | 需要多房间时用子 Actor，每个房间一个实例 |
| 没有断线重连 | 客户端需要处理重连与状态恢复 |
| 没有鉴权 | 实际项目应有 token 校验，见[多节点集群](/examples/demo-cluster) |

::: tip 关于 PacketSpendTime
`protocol.go` 里有个 `PacketSpendTime()` 方法，用客户端带来的 `PacketTime` 减去当前时间，可以粗略衡量一条消息从客户端发出到服务端处理的耗时。做延迟统计时可以用。
:::

## 下一步

- 看懂整体结构：[架构总览](/guides/architecture)
- 想看多节点、跨节点 RPC：[多节点集群](/examples/demo-cluster)
- 想接入数据库：[接入数据库](/examples/demo-gorm)
- 想了解 Actor 模型细节：[Actor 模型](/core/actor-model)
- 想读懂客户端：[客户端对接](/advanced/client)
