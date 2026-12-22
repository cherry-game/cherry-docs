# 网络数据包

框架把「连接层」和「协议层」分开：连接器负责收发字节流，**网络解析器（NetParser）** 负责编解码、握手、心跳和消息路由。框架内置两种协议实现。

| 解析器 | 导入路径 | 报文头 | 适用场景 |
|--------|---------|--------|---------|
| Pomelo | `net/parser/pomelo` | 4 字节 | 默认方案，支持路由、握手、心跳、字典压缩 |
| Simple | `net/parser/simple` | 8 字节 | 轻量自定义协议，用 MID 匹配请求 |

## Pomelo 协议

Pomelo 协议是框架的默认方案，浏览器端可以直接使用 `pomelo-client` SDK。v1.8.x 起前端入口是 `pomelo.NewGate(app)`，它负责协议配置、连接器与每连接 Agent Actor 的装配，本身不是 Actor。

### 报文结构

包体 = **4 字节包头 + 包内容**：

| 偏移 | 长度 | 字段 | 说明 |
|------|------|------|------|
| 0 | 1 字节 | `type` | 包类型 |
| 1 | 3 字节 | `length` | 内容长度，**大端序** |

因为长度字段只有 3 字节，单个包最大 `1 << 24` = **16MB**。

### 包类型

| 类型 | 值 | 说明 |
|------|-----|------|
| `None` | `0x00` | 空 |
| `Handshake` | `0x01` | 握手请求 / 握手响应 |
| `HandshakeAck` | `0x02` | 客户端握手确认 |
| `Heartbeat` | `0x03` | 心跳 |
| `Data` | `0x04` | 业务数据包 |
| `Kick` | `0x05` | 服务端踢下线 |

### 包大小限制

默认读写上限都是 16MB，通过 `Gate.Command()` 在 `Gate.Load()` 之前按需调整：

```go
gate := pomelo.NewGate(app)

gate.Command().SetReadMaxPacketSize(1 << 20)  // 读上限 1MB
gate.Command().SetWriteMaxPacketSize(1 << 20) // 写上限 1MB
```

传入 `<= 0` 会回落到默认值 16MB。超出上限时读/写都会返回 `PacketSizeExceed` 错误。

::: warning 调小要谨慎
上调上限等于放大了单个连接的攻击面。如果客户端可能发送超大包，建议**调小**而不是保留默认的 16MB。
:::

### Gate 与协议配置（Command）

`Gate` 实现 `facade.INetParser`：

```go
type INetParser interface {
	Load()                             // 注册协议 Agent Actor，绑定连接器 OnConnect
	AddConnector(connector IConnector) // 挂载连接器
	Connectors() []IConnector          // 返回已挂载的连接器
}
```

Gate 自身的方法：

| 方法 | 说明 |
|------|------|
| `pomelo.NewGate(app)` | 创建前端（`app` 不能为 nil） |
| `AddConnector(conn)` | 挂载连接器，可挂多个 |
| `SetNewAgentFunc(fn)` | 自定义每连接 Actor 工厂（默认返回 `pomelo.NewAgentActor(agent)`） |
| `Command()` | 取得 `*Command` 协议配置 |
| `SetCommand(cmd)` | 用预配置的 `Command` 替换默认实例（必须由 `NewCommand()` 创建） |

`Command` 由 `NewCommand()` 构造，**所有配置必须在 `Gate.Load()`（启动时自动调用）之前完成**，运行期视为不可变：

| 方法 | 默认 | 说明 |
|------|------|------|
| `SetHeartbeat(d)` | 60s | 心跳间隔（握手时通过 `sys.heartbeat` 下发）；小于 1 秒回落为 60s |
| `SetWriteBacklog(n)` | 64 | 写缓冲与待发队列长度 |
| `SetReadMaxPacketSize(size)` | 16MB | 读包大小上限；`<=0` 回落默认值 |
| `SetWriteMaxPacketSize(size)` | 16MB | 写包大小上限；`<=0` 回落默认值 |
| `SetDictionary(dict)` | 空 | 路由压缩字典（`map[string]uint16`） |
| `SetDataCompression(bool)` | false | 开启/关闭 data 段 zlib 压缩 |
| `SetSysData(key, val)` | — | 追加/覆盖握手响应 `sys` 字段 |
| `SetData(key, val)` | — | 仅当 `sys` 中该 key 不存在时写入（`Init` 用它填充 `heartbeat` / `dict` / `serializer`） |
| `SetOnDataRoute(fn)` | `DefaultDataRoute` | 数据消息路由回调 |
| `SetOnPacket(typ, fn)` | 内置处理 | 替换某类包的处理器 |
| `SetOnPacketFunc()` | — | 安装默认包处理器（`Load` 时自动调用） |
| `SetHandshakeBytes()` / `SetHeartbeatBytes()` | — | 预编码握手/心跳包（`Load` 时自动调用） |
| `EncodePacket` / `EncodeMessage` / `DecodeMessage` | — | 低层编解码辅助 |

### 每连接 Agent Actor

`Gate` 每接受一条连接：

1. 生成唯一 `sid`，创建 `Agent`（`agentPath = {nodeID}.{sid}`）
2. 调用 `SetNewAgentFunc` 工厂得到本连接的 Actor handler（默认 `pomelo.NewAgentActor(agent)`）
3. 以 `sid` 为 actorID 创建独立 Actor，路径为 `{nodeID}.{sid}`
4. 绑定 sid 查找表并启动 Agent 的读写协程

默认的 `pomelo.AgentActor` 注册了 `response` / `push` / `kick` 三个下发处理函数。业务通常嵌入它来扩展连接级逻辑：

```go
type myAgentActor struct {
	pomelo.AgentActor
}

gate.SetNewAgentFunc(func(agent *pomelo.Agent) cfacade.IActorHandler {
	a := &myAgentActor{AgentActor: *pomelo.NewAgentActor(agent)}
	agent.AddOnClose(a.onClose) // 只能在 agent.Run() 之前（即工厂函数内）注册
	return a
})
```

::: warning 连接关闭后业务负责回收连接 Actor
`Agent.AddOnClose` 回调运行在连接的写协程上，只能做「向 Actor 投递消息」这类轻量动作。v1.8.x 约定：框架不会自动退出连接对应的 Agent Actor，业务应在断线回调里向自己的 Actor 发消息，在 Actor 的 goroutine 里完成清理并调用 `Exit()`。
:::

### 消息路由

Pomelo 的路由字符串是**三段式**，由 `.` 分隔（`DecodeRoute` 要求恰好 3 段且非空）：

```
room.room.login
└─┬─┘ └─┬─┘ └─┬─┘
  │     │     └── 方法名
  │     └──────── handle 名，对应 Actor 的 AliasID
  └────────────── 节点类型
```

`DefaultDataRoute` 的处理逻辑：

1. 如果 `route.NodeType()` 与当前节点类型相同 —— 投递到当前连接自己的 Agent Actor（`agent.AgentPath()`），路径为 `<节点id>.<sid>`
2. 否则检查连接已绑定 uid，再从发现服务随机选一个该类型的节点，经 `ClusterLocalDataRoute` 发到目标节点

```go
// 默认路由
func DefaultDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message)

// 投递到本节点指定 Actor 路径
func LocalDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message, targetPath string)

// 通过集群投递到其它节点（集群组件的 local subject）
func ClusterLocalDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message, nodeID, targetPath string) error
```

::: warning 版本变化
从 **v1.6.8** 起，pomelo 的 `DefaultDataRoute`、`LocalDataRoute`、`ClusterLocalDataRoute` 都**移除了 `session` 参数** —— session 在函数内部用 `agent.NewSession(msg.ID)` 构造。v1.8.x 起默认路由的本地目标改为 `agent.AgentPath()`（每连接 Agent Actor），不再有解析器 Actor / `<节点id>.user.<sid>` 子 Actor。
:::

::: warning 两个协议的参数顺序不同
两个解析器的 `DefaultDataRoute` 都接收 `(agent, route, msg)` 或 `(agent, msg, route)`，**顺序正好相反**：

```go
// pomelo
func DefaultDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message)

// simple
func DefaultDataRoute(agent *Agent, msg *Message, route *NodeRoute)
```

路由对象的类型也不同（`pmessage.Route` vs `NodeRoute`）。从旧版本升级或跨协议移植代码时容易搞混，注意区分。
:::

### 自定义路由

```go
gate.Command().SetOnDataRoute(func(agent *pomelo.Agent, route *pmessage.Route, msg *pmessage.Message) {
	session := agent.NewSession(msg.ID)

	if msg.Route == "room.room.login" {
		// 登录消息投给房间 Actor，路径：节点id.room
		targetPath := cfacade.NewPath(agent.NodeID(), route.HandleName())
		pomelo.LocalDataRoute(agent, route, msg, targetPath)
		return
	}

	if !session.IsBind() {
		agent.ResponseCode(session, ccode.SessionUIDNotBind, true)
		return
	}

	// 其余消息投给两段式路径，由父 Actor 统一处理
	targetPath := cfacade.NewPath(agent.NodeID(), route.HandleName())
	pomelo.LocalDataRoute(agent, route, msg, targetPath)
})
```

## Simple 协议

Simple 是轻量协议，用 `MID` 直接匹配请求与响应，适合自研客户端。它仍是「解析器 Actor + 每连接子 Actor」的模式：

```go
agentActor := simple.NewActor(app, "user") // 解析器本身是一个 Actor（agentActorID = "user"）
```

### 报文结构

包体 = **8 字节包头 + 包内容**：

| 偏移 | 长度 | 字段 |
|------|------|------|
| 0 | 4 字节 | `MID`（uint32） |
| 4 | 4 字节 | `DataLen`（uint32） |
| 8 | `DataLen` | `Data` |

字节序可通过 `SetEndian` 配置，默认**大端**。

::: tip 数据长度上限
默认单条消息的数据上限是 **4096 字节**，可以通过 `SetMaxDataLength(size)` 调整（`0` 忽略）。超过上限返回 `PacketSizeExceed`。
:::

### 使用方式

simple 用 `mid → NodeRoute` 的映射表来路由，而不是解析路由字符串：

```go
type NodeRoute struct {
	NodeType string // 目标节点类型
	ActorID  string // 目标 Actor id
	FuncName string // 目标函数名
}

// 注意接收的是指针
agentActor.AddNodeRoute(mid, &NodeRoute{
	NodeType: "game",
	ActorID:  "player",
	FuncName: "enter",
})
```

解析器配置方法：

| 方法 | 说明 |
|------|------|
| `AddConnector(conn)` | 挂载连接器（监听在连接器组件的 `OnRunning` 开始） |
| `AddNodeRoute(mid, *NodeRoute)` | 注册 mid → 路由的映射，**参数是指针** |
| `SetOnDataRoute(fn DataRouteFunc)` | 自定义数据路由 |
| `SetHeartbeatTime(d)` | 心跳间隔（大于 1 秒才生效，默认 60s） |
| `SetWriteBacklog(n)` | 写缓冲队列长度（`>0` 生效，默认 64） |
| `SetMaxDataLength(size)` | 单条消息数据长度上限（`>0` 生效，默认 4096） |
| `SetEndian(order)` | 字节序，默认大端 |
| `SetOnNewAgent(fn)` | 新连接建立回调（可在回调里创建每连接子 Actor） |

### 路由函数的 session 差异

`DefaultDataRoute` 在两个协议里都**不接收** session 参数，由内部 `agent.NewSession(...)` 构造。但底层投递函数的签名不同：

```go
// pomelo：v1.6.8 起已移除 session
func LocalDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message, targetPath string)
func ClusterLocalDataRoute(agent *Agent, route *pmessage.Route, msg *pmessage.Message, nodeID, targetPath string) error

// simple：仍然接收 session
func LocalDataRoute(agent *Agent, session *cproto.Session, msg *Message, nodeRoute *NodeRoute, targetPath string)
func ClusterLocalDataRoute(agent *Agent, session *cproto.Session, msg *Message, nodeRoute *NodeRoute, nodeID, targetPath string) error
```

自定义路由时如果直接调用这两个函数，注意按对应协议的签名传参——simple 中 `DefaultDataRoute` 会先构造 `session := agent.NewSession(msg.MID)`；默认本地目标路径是 `NewChildPath(nodeID, route.ActorID, session.Sid)`。

## 消息序列化

框架自带两种序列化方式：

| 序列化 | 说明 |
|--------|------|
| JSON | 可读性好，浏览器端调试方便 |
| Protobuf | 体积小、速度快，生产环境推荐 |

```go
import cserializer "github.com/cherry-game/cherry/net/serializer"

// 网页调试用 JSON（默认是 protobuf），必须在 Startup 之前设置
app.SetSerializer(cserializer.NewJSON())
```

## 跨节点报文

节点之间的 Actor 消息由 `cfacade.IMessageCodec` 编解码，默认实现是 `net/message/codec` 的 `ProtobufCodec`（使用 `ClusterPacket` 传输）：

```go
type IMessageCodec interface {
	Name() string
	Marshal(msg *Message) ([]byte, error)
	Unmarshal(data []byte, msg *Message) error
}
```

`ClusterPacket` 字段：

| 字段 | 说明 |
|------|------|
| `buildTime` | 消息构造时间 |
| `sourcePath` | 来源 Actor 路径 |
| `targetPath` | 目标 Actor 路径 |
| `funcName` | 调用的方法名 |
| `argBytes` | 序列化后的参数 |
| `session` | 会话数据 |

集群组件（`net/cluster`）提供 `SetMessageCodec(codec)` 可在 `Init` 前替换默认编解码器；否则业务代码无需感知。`Message` 对象本身由 GC 管理（没有对象池，也不需要 `Recycle()`）。
