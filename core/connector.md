# 连接器

连接器负责监听端口、接受客户端连接，并把连接交给网络解析器（parser）处理。连接器本身也是组件，跟随框架的生命周期启动和关闭。

## 支持的连接器

| 连接器 | 构造函数 | 协议 | 说明 |
|--------|---------|------|------|
| WebSocket | `cconnector.NewWS(address, opts...)` | WebSocket | 浏览器 / H5 客户端常用 |
| TCP | `cconnector.NewTCP(address, opts...)` | TCP | 原生客户端、压测机器人 |
| HTTP Server | — | — | 见 [gin 组件](/core/gin) |
| HTTP Client | — | — | 见 `extend/http`，不属于连接器 |
| KCP | — | — | 尚未实现 |

::: tip HTTP Server 在哪
Cherry 核心仓库不提供 HTTP Server 连接器。需要 HTTP 服务时使用 [gin 组件](/core/gin)，它以组件形式提供完整的 HTTP 服务能力（路由、静态文件、中间件）。
:::

## 连接器接口

```go
type IConnector interface {
	IComponentHandler
	OnConnect(fn OnConnectFunc)
}

type OnConnectFunc func(conn net.Conn)
```

连接器实现 `IComponentHandler` 生命周期：`Init` / `OnRunning` / `OnStop` 等。**监听在 `OnRunning()` 阶段开始**（非阻塞），`OnStop()` 时关闭监听。`OnConnect` 注册的是每个新连接的回调，由 parser 在 `Load()` 时绑定。

内置连接器的组件名（同时会参与组件重名校验）：

| 连接器 | 组件名 |
|--------|--------|
| TCP | `tcp_connector` |
| WebSocket | `websocket_connector` |

## 使用方式

连接器不会单独注册，而是挂在网络解析器（parser）上。v1.8.x 的 pomelo 前端使用 `pomelo.NewGate(app)`；`Application.Startup()` 会把 parser 里的连接器自动纳入组件编排，在 `OnRunning` 阶段开始监听：

```go
gate := pomelo.NewGate(app)
gate.AddConnector(cconnector.NewWS(":34590")) // 监听 34590
app.SetNetParser(gate)
app.Startup() // 解析器 Load 后，连接器在 OnRunning 开始监听
```

一个 parser 可以挂多个连接器，同时监听多个端口：

```go
gate.AddConnector(cconnector.NewWS(":34590"))  // 给 H5 客户端
gate.AddConnector(cconnector.NewTCP(":10011")) // 给原生/压测客户端
app.SetNetParser(gate)
```

## 选项

```go
import cconnector "github.com/cherry-game/cherry/net/connector"

// 启用 TLS
conn := cconnector.NewWS(":443",
	cconnector.WithCert("server.crt", "server.key"),
)

// 调整连接 channel 缓冲大小
conn := cconnector.NewTCP(":10011",
	cconnector.WithChanSize(1024),
)
```

| 选项 | 说明 |
|------|------|
| `WithCert(certFile, keyFile)` | 启用 TLS/SSL 证书；两者为空时忽略并报错 |
| `WithChanSize(size)` | 设置连接 channel 缓冲大小（默认 256，仅 `>1` 时生效） |

底层 `Connector` 提供的 `GetListener(certFile, keyFile, address)` 会根据是否传证书决定监听方式，传了证书就是 TLS 监听；`Connector.Stop()` 一旦停止就不可再次启动（终态）。

## 完整示例

以单节点聊天室为例，用 WebSocket 连接器对外提供服务：

```go
func main() {
	app := cherry.Configure(
		"../../config/demo-chat.json",
		"room-1",
		true,               // isFrontend = true 才能使用连接器
		cherry.Standalone,
	)

	app.SetSerializer(cserializer.NewJSON())

	gate := pomelo.NewGate(app)
	gate.Command().SetOnDataRoute(onDataRoute)
	gate.AddConnector(cconnector.NewWS(":34590"))

	// 每条连接创建一个独立 Agent Actor（actorID = sid，路径 节点id.sid）
	// 工厂函数在 agent.Run() 之前同步调用，是注册断线回调的正确时机
	gate.SetNewAgentFunc(func(agent *pomelo.Agent) cfacade.IActorHandler {
		a := &myAgentActor{AgentActor: *pomelo.NewAgentActor(agent)}
		agent.AddOnClose(a.onClose)
		return a
	})

	app.SetNetParser(gate)
	app.Startup()
}
```

::: warning isFrontend 必须为 true
`cherry.Configure(path, nodeID, isFrontend, mode)` 的第三个参数是 `isFrontend`。只有前端节点才允许使用连接器——它决定了框架是否在启动时加载网络解析器。gate、room 这类直接面向客户端的节点都要传 `true`；game、center 这类纯逻辑节点传 `false`。
:::

## 连接建立后

pomelo 解析器（`Gate`）在 `onConnect` 中为每条新连接：

1. 生成 `sid`，创建 `Agent`（连接的代表，负责读写、心跳、session 数据）
2. 调用 `gate.SetNewAgentFunc` 工厂（默认返回 `pomelo.NewAgentActor(agent)`）得到该连接的 Actor handler
3. 以 `sid` 为 actorID 创建一个**独立的 Agent Actor**，路径为 `{nodeID}.{sid}`
4. 绑定 sid 到全局查找表，并启动 Agent 的读写协程

工厂里可以注册 `Agent.AddOnClose`（断线回调，运行在连接的写协程上，只应做投递消息这类轻量操作），也可以在自定义 Actor 中嵌入 `pomelo.AgentActor` 扩展连接级业务。

数据到达后的解析与路由细节见 [网络数据包](/core/net-packet)。
