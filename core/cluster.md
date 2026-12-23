# 通信 & 集群

Cherry 的所有节点通过 **NATS** 通信。跨节点调用、节点发现、RPC 回包都建立在 NATS 之上，框架已经把这层封装好，业务代码只需操作 Actor 路径。

- **传输层**：固定使用 NATS，`ICluster.Mode()` 返回 `"nats"`
- **发现服务**：三种实现可选 —— `default`（读本地配置）/ `nats`（单 server 快照广播）/ `etcd`（分布式）
- **调用方式**：同步 / 异步 RPC，以及原始 subject 的发布与请求

## 集群组件

接口定义在 `facade/cluster.go`：

```go
type ICluster interface {
	Mode() string // 传输模式，当前为 "nats"

	PublishLocal(nodeID string, msg *Message) error        // 投递到本节点，不序列化
	PublishRemote(nodeID string, msg *Message) error       // 投递到指定远程节点
	PublishRemoteType(nodeType string, msg *Message) error // 投递到某类型的随机节点

	RequestRemote(nodeID string, msg *Message, timeout ...time.Duration) ([]byte, error)
	RequestSync(subject string, data []byte, timeout ...time.Duration) ([]byte, error)
	RequestReply(reqID, replySubject string, data []byte) error

	RawPublish(subject string, data []byte) error
	RawRequest(subject string, data []byte, timeout ...time.Duration) ([]byte, error)
}
```

| 方法 | 说明 |
|------|------|
| `PublishLocal` | 消息在本进程内传递，**不序列化**，开销最小 |
| `PublishRemote` | 序列化后经 NATS 发到指定 nodeID |
| `PublishRemoteType` | 发到某节点类型下随机一个节点，用于负载均衡 |
| `RequestRemote` | 发出并等待应答，返回原始 payload 与 error（`v1.8.x` 起不再返回 `int32` 状态码） |
| `RequestSync` | 面向**已知 subject** 的请求应答，不做发现查询；reqID 由内部生成，超时后迟到的应答会被丢弃 |
| `RequestReply` | 低层封装，用来把应答发回请求方（`replySubject` + `reqID` 头） |
| `RawPublish` / `RawRequest` | 直接对原始 subject 收发，用于和外部服务对接 |

::: tip PublishLocal vs PublishRemote
同一个 subject 上，「local」指本进程投递、「remote」指跨进程投递。`PublishLocal(nodeID, msg)` 里的 `nodeID` 仍然是必填的——框架靠它从发现服务校验目标节点并得到 nodeType。
:::

跨节点消息默认使用 `net/message/codec` 的 `ProtobufCodec`（`ClusterPacket` proto）编解码；集群组件提供 `SetMessageCodec(codec cfacade.IMessageCodec)`，可在 `Init` 前替换。

### NATS Subject 格式

```
cherry-{prefix}.local.{nodeType}.{nodeID}
cherry-{prefix}.remote.{nodeType}.{nodeID}
cherry-{prefix}.remoteType.{nodeType}
cherry-{prefix}.reply.{nodeType}.{nodeID}
```

`prefix` 来自 `cluster.nats.prefix`，默认 `node`。比如节点 `gc-gate-1`（类型 `gate`）订阅的 remote subject 是：

```
cherry-node.remote.gate.gc-gate-1
```

集群组件只使用**一个** NATS 连接（连接名 `cluster`），同时承担订阅与发送 / 请求 / 应答（`v1.8.2` 起由原来的 `publishConnect`（发送 / 请求 / 应答）和 `subscribeConnect`（订阅）两个连接合并为一个）。应答通过专用 reply subject 匹配，**超时后迟到的应答会被丢弃**，不会串到下一个请求。

## 发现服务

接口定义在 `facade/cluster.go`：

```go
type IDiscovery interface {
	Mode() string
	Map() map[string]IMember
	ListByType(nodeType string, filterNodeID ...string) []IMember
	Random(nodeType string) (IMember, bool)
	GetMember(nodeID string) (member IMember, found bool)
	UpdateSetting(key, value string)
	UpdateSettings(settings map[string]string)
	OnAddMember(listener MemberListener)
	OnUpdateMember(listener MemberListener)
	OnRemoveMember(listener MemberListener)
	OnConnect(listener ConnectListener)       // v1.8.2 新增：首次连接成功
	OnDisconnect(listener DisconnectListener) // v1.8.2 新增：已连接后断开
	OnReconnect(listener ReconnectListener)   // v1.8.2 新增：断开后重新连接
}

type IMember interface {
	GetNodeID() string
	GetNodeType() string
	GetSettings() map[string]string
}

// v1.8.2 新增的连接状态监听类型，回调入参为当前 IApplication
type ConnectListener func(app IApplication)
type DisconnectListener func(app IApplication)
type ReconnectListener func(app IApplication)
```

::: warning IMember 不再提供地址
`v1.8.x` 起 `IMember` 去掉了 `GetAddress()`，profile 节点配置也不再有 `rpc_address` 字段；跨节点通信完全依赖 NATS subject 与节点 ID。节点 `address` 只用于前端节点的监听地址。
:::

### 三种模式

| 模式 | `mode` 值 | 适用场景 |
|------|----------|---------|
| 本地配置 | `default` | 单进程开发、测试，直接读 profile 里的节点表，无需额外部署 |
| NATS 单 server | `nats` | 中小规模集群（建议 1000 节点以内），复用 NATS，不需要额外中间件 |
| etcd | `etcd` | 多节点生产环境，依赖 etcd 集群，见 [etcd 组件](/core/etcd) |

### default 模式

节点信息直接写在 profile 里，不需要任何额外服务；启动时一次性加载，之后不自动增删成员，也不做心跳检测：

```json
{
    "cluster": {
        "discovery": {
            "mode": "default"
        }
    },
    "node": {
        "game": [
            {
                "node_id": "game-1",
                "__settings__": { "region": "us-west" }
            }
        ],
        "gate": [
            {
                "node_id": "gate-1"
            }
        ]
    }
}
```

`UpdateSetting(s)` 在 default 模式下只更新本节点成员并通知本地 listener。

### nats 模式

指定一个节点作为 server（`master_node_id`），其余节点作为 client 向它注册并定期心跳。server 是唯一成员写入方，负责把完整成员表以**全量快照**广播给所有 client：

```json
{
    "cluster": {
        "discovery": { "mode": "nats" },
        "nats": {
            "prefix": "node",
            "master_node_id": "master-1",
            "address": "nats://127.0.0.1:4222"
        }
    },
    "node": {
        "game": [
            {
                "node_id": "game-1",
                "__settings__": {
                    "cluster_heartbeat_interval": 1,
                    "cluster_heartbeat_timeout": 3
                }
            }
        ]
    }
}
```

`master_node_id` 必须与真正跑 server 的那个节点的 `node_id` 一致。所有节点的 `cluster.nats.prefix` 与 `master_node_id` 必须一致。

::: warning 启动顺序
server 节点必须**最先启动**。client 会自动重试注册，顺序不强制，但 server 不在时成员表无法更新。
:::

#### 发现协议（v1.8.1）

发现服务有两个 NATS subject：

```
cherry.{prefix}.discovery.{serverID}.event     # server -> 所有 client：快照、踢除、下线通知
cherry.{prefix}.discovery.{serverID}.request   # client -> server：注册、心跳、更新、注销
```

消息头（NATS Header）：

| header | 方向 | 说明 |
|--------|------|------|
| `action` | 全部 | 动作名 |
| `instance_id` | client 请求 | client 进程实例 ID，用于同 nodeID 接管 |
| `server_epoch` | server 消息 | server 启动时生成的 epoch，用于识别 server 重启 |
| `revision` | server 快照 | 同一 epoch 内单调递增的快照版本（从 1 开始），旧/重复版本被丢弃 |
| `target_node_id` | server 定向消息 | kick 的目标节点 |

| action | 方向 | 说明 |
|--------|------|------|
| `register` | client → server | 注册 / 重新注册（带完整成员信息） |
| `heartbeat` | client → server | 心跳保活 |
| `update` | client → server | 本节点 settings 变更 |
| `unregister` | client → server | 优雅退出，请求移除自己 |
| `snapshot` | server → 全部 | 完整成员表快照（`MemberList`） |
| `kick` | server → 指定节点 | 旧实例被同 nodeID 新实例接管时踢除 |
| `server_offline` | server → 全部 | server 优雅下线通知 |

#### 运行流程

```
1. server 启动：生成新的 server_epoch，启动单 run loop（inbox 通道 + 超时 ticker）
2. client 启动：持续发送 register（带自己的 instance_id），直到从快照里看到自己；之后按间隔发 heartbeat
3. 任何成员变更（注册 / settings 变更 / 退出 / 心跳超时）由 server 合并后广播全量 snapshot（epoch + revision）
4. client 收到 snapshot：以快照为准 upsert 成员并移除快照中不存在的成员（自己除外）；
   同一 epoch 中 revision 不更新的快照直接跳过
5. 心跳超时：server 按节点的 cluster_heartbeat_timeout 移除失联节点并广播快照
6. client 退出：发送 unregister；server 移除该成员并广播快照
7. server 优雅退出：广播 server_offline；client 停止心跳，持续重试 register 直到 server 恢复
8. server 重启：client 观察到新的 server_epoch，在宽限期（3×心跳间隔）内保留旧成员表，
   宽限期后再清理仍未重新注册的成员，避免误删
9. 同 nodeID 重复启动：新实例注册后 server kick 旧实例；被踢的 client 停止心跳、
   清空本地成员表并关闭 discovery 与 cluster 的 NATS 连接（进程不退出，但无法再跨节点通信）
```

心跳间隔和超时取自节点 `__settings__`：`cluster_heartbeat_interval`（默认 1 秒）、`cluster_heartbeat_timeout`（默认 3 秒）。若 `interval × 2 >= timeout`，框架会自动把心跳间隔下调为 `timeout / 3`（最小 1 秒）并打印 warning。

::: warning nats 模式的限制
- server 为单点，没有选举 / 故障转移；server 挂掉期间成员视图冻结，新节点无法加入，已有节点之间的通信不受影响
- 基于 NATS core（at-most-once），断线重连期间的消息不会重放
- 超过 1000 节点或需要高可用时，使用 etcd 模式
:::

### etcd 模式

etcd 实现位于独立组件仓库 [components/etcd](/core/etcd)，不会自动注册：

```go
import (
	cherryDiscovery "github.com/cherry-game/cherry/net/discovery"
	cherryETCD "github.com/cherry-game/components/etcd"
)

func main() {
	cherryDiscovery.Register(cherryETCD.New()) // 必须在 app.Startup() 之前
	// ...
}
```

profile 中设置 `cluster.discovery.mode = "etcd"` 并配置 `cluster.etcd` 参数，详见 [etcd 组件](/core/etcd)。

### 业务层用法

```go
discovery := app.Discovery()

// 成员查询
all := discovery.Map()                               // 所有成员
games := discovery.ListByType("game")                // 按类型过滤
others := discovery.ListByType("gate", app.NodeID()) // 排除自己
member, ok := discovery.Random("gate")               // 随机取一个
member, ok := discovery.GetMember("game-1")          // 按 nodeID 查找

// Settings 同步：更新当前节点，并同步到其它节点
discovery.UpdateSetting("region", "us-east")
discovery.UpdateSettings(map[string]string{"region": "us-east", "zone": "a"})

// 成员变更监听
discovery.OnAddMember(func(member cfacade.IMember) {
	// 新节点加入
})
discovery.OnUpdateMember(func(member cfacade.IMember) {
	// 节点 settings 变更
})
discovery.OnRemoveMember(func(member cfacade.IMember) {
	// 节点离开
})

// 连接状态监听（v1.8.2 新增，与具体后端实现无关，回调入参为当前 IApplication）
discovery.OnConnect(func(app cfacade.IApplication) {
	// 发现服务首次连接成功
})
discovery.OnDisconnect(func(app cfacade.IApplication) {
	// 已连接状态下发现服务断开
})
discovery.OnReconnect(func(app cfacade.IApplication) {
	// 断开后重新连接成功
})
```

::: tip 成员对象是只读快照
查询接口返回的成员是**只读视图**，不要修改返回的 member 及其 `Settings` map；更新成员时框架内部会生成新对象替换旧条目。listener 回调在锁外执行，事件可能和后续变更交错——把回调当作提示，需要权威状态时重新调 `GetMember`。`Map()` 中的成员也为只读。
:::

### 连接状态事件（v1.8.2）

`IDiscovery` 新增 `OnConnect` / `OnDisconnect` / `OnReconnect` 三个监听注册方法，用于感知发现服务的连通性变化（断线告警、监控上报、发现服务不可用时暂停跨节点业务等），业务代码不需要感知底层 NATS / etcd 细节。回调入参是当前 `IApplication`，**不携带断开原因**，也不区分是 NATS 断开、server 离线还是被踢。

通用事件层维护三态 `never-connected → connected → disconnected`，只在状态真正变化时触发一次：

| 当前状态 | 后端上报 | 触发事件 | 新状态 |
|----------|----------|----------|--------|
| never-connected | 已连接 | `OnConnect` | connected |
| connected | 已断开 | `OnDisconnect` | disconnected |
| disconnected | 已连接 | `OnReconnect` | connected |
| connected | 已连接 | 无（去重） | connected |
| disconnected | 已断开 | 无（去重） | disconnected |
| never-connected | 已断开 | 无（启动未连上不算断开） | never-connected |

各模式的「已连接 / 已断开」判定：

| 模式 | 已连接 | 已断开 | 备注 |
|------|--------|--------|------|
| `default` | profile 节点表加载完成 | —（无断开场景） | 首次 `OnConnect` 推迟到组件 `OnRunning` 触发 |
| `nats` server | NATS 连接正常 | NATS 连接断开 / 被关闭 | 重连成功触发 `OnReconnect` |
| `nats` client | 注册成功（收到的成员快照包含自己） | NATS 断开，或收到 `server_offline` 后未重新注册成功 | 重新注册成功触发 `OnReconnect`；被踢视为**终态断开**：触发一次 `OnDisconnect` 后不再重连，也不会再触发 `OnReconnect` |
| `etcd` | —（见下方说明） | —（见下方说明） | etcd 组件 v1.8.2 内嵌 `ComponentDefault` 自动继承这三个方法，但当前版本尚未上报连接事实，回调不会触发 |

使用时注意：

- **注册时机**：业务应在组件的 `Init` / `OnAfterInit` 里注册监听。首次 `OnConnect` 统一在**应用进入运行阶段后**触发（`nats` client 天然在 `OnRunning` 之后注册成功；`nats` server 与 `default` 推迟到 discovery 组件的 `OnRunning` 才通知），在 `OnRunning` 里才注册可能错过首次 `OnConnect`。
- **不回放、不提供查询**：注册监听时不会立即回放当前状态，也没有 `Connected() bool` 这类查询接口或注销监听接口；需要当前状态请在业务侧根据事件自行维护，或查成员表。
- **主动关闭不触发断开**：组件 `OnStop` / 连接 `Close` 导致的关闭不触发 `OnDisconnect`；只有运行期的连通性变化才会通知。
- **回调并发**：回调在触发事件的 goroutine 上**同步**执行（后端连接回调或生命周期 goroutine），必须快速返回，禁止阻塞、耗时操作或等待 discovery 本身；单个 listener panic 会被隔离不影响其他 listener；通知期间新增的 listener 不接收本次事件；`nil` listener 静默忽略。
- **底层钩子**：`net/nats.Connect` 新增了 `OnDisconnect(func(err error))`、`OnReconnect(func())`、`OnClosed(func())` 三个钩子（必须在 `Connect()` 之前注册），供自定义发现后端感知 NATS 连接状态。

### 自定义发现服务后端

接口是开放的，实现 `cfacade.IDiscoveryComponent`（`IComponentHandler + IDiscovery`）即可。两种实现方式：

**方式一：直接实现 `IDiscoveryComponent`**

```go
type MyDiscovery struct {
	cfacade.ComponentBase
}

func (m *MyDiscovery) Mode() string { return "my-mode" }
func (m *MyDiscovery) Name() string { return "my_discovery" }
func (m *MyDiscovery) Init()        { /* ... */ }
func (m *MyDiscovery) OnRunning()   { /* 启动后台循环 */ }
func (m *MyDiscovery) OnStop()      { /* 停止 */ }
// ... 实现 IDiscovery 的全部方法（含 v1.8.2 新增的 OnConnect / OnDisconnect / OnReconnect）
```

**方式二：内嵌 `ComponentDefault`**（推荐）

复用成员存储、只读快照和 listener 通知逻辑，只关注传输层：

```go
type MyDiscovery struct {
	cherryDiscovery.ComponentDefault
	thisMember *cproto.Member
}

func (m *MyDiscovery) Mode() string        { return "my-mode" }
func (m *MyDiscovery) Name() string        { return "my-mode" } // 默认 Name() 为 "discovery"

func (m *MyDiscovery) Init() {
	m.ComponentDefault.Init()
	// 初始化传输层...
}

func (m *MyDiscovery) OnRunning() {
	// 启动注册/心跳循环；连接就绪后调用 m.NotifyConnected() 上报
	// 断开时调用 m.NotifyDisconnected()
}

// 内嵌 ComponentDefault 时 OnConnect / OnDisconnect / OnReconnect 已自动实现，
// 自定义后端只需在传输层上报「已连接 / 已断开」事实，由通用事件层负责状态机与去重

func (m *MyDiscovery) UpdateSetting(key, value string) {
	m.ComponentDefault.UpdateSetting(key, value)
	// 通过传输层广播变更...
}
```

注册到框架（两种方式等价，都是在 `Startup()` 之前把实现写入发现服务注册表）：

```go
func init() {
	cherryDiscovery.Register(&MyDiscovery{})
}
```

或者通过 builder 指定：

```go
app := cherry.Configure(path, nodeID, false, cherry.Cluster)
app.SetDiscovery(cherryETCD.New()) // 内部调用 cherryDiscovery.Register
app.Startup()
```

`Startup()` 内部会读取 `cluster.discovery.mode`，按名字从注册表查出对应实现。`Register()` 在组件为 nil 或 `Mode()` 为空时会 `Fatal`。

`ComponentDefault` 已实现的能力：`Map`、`ListByType`、`Random`、`GetMember`、`GetProtoMember`、`GetCloneMember`、`GetType`、`AddMember`、`UpdateMember`、`ReplaceMember`、`RemoveMember`、`UpdateSetting(s)`、`OnAddMember` / `OnUpdateMember` / `OnRemoveMember`，以及 v1.8.2 新增的 `OnConnect` / `OnDisconnect` / `OnReconnect` 和供后端上报用的 `NotifyConnected()` / `NotifyDisconnected()`。

## 配置参考

### cluster.discovery

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `mode` | string | — | 发现服务模式：`default` / `nats` / `etcd` |

### cluster.nats

集群组件与 nats 发现服务共用这一段配置：

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `address` | string | — | NATS 服务地址，如 `nats://127.0.0.1:4222`，**为空会报错** |
| `prefix` | string | `node` | 集群与发现服务的 subject 前缀 |
| `master_node_id` | string | — | nats 发现模式的 server 节点 ID，须与运行 server 的节点 `node_id` 一致；**缺失会 Fatal** |
| `reconnect_delay` | int | `1` | 重连间隔（秒） |
| `request_timeout` | int | `1` | 请求超时（秒） |
| `max_reconnects` | int | `0` | 最大重连次数，`0` 表示不限 |
| `user` | string | `""` | NATS 用户名 |
| `password` | string | `""` | NATS 密码 |
| `is_stats` | bool | `false` | 是否输出连接统计日志 |
| `stats_interval` | int | `30` | 统计日志间隔（秒） |

### 节点 settings（`node.<type>[].__settings__`）

仅 nats 发现模式使用：

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `cluster_heartbeat_interval` | int（秒） | `1` | client 心跳间隔；若 `interval × 2 >= timeout` 会自动下调为 `timeout / 3`（最小 1 秒） |
| `cluster_heartbeat_timeout` | int（秒） | `3` | 节点心跳超时判定时间 |

完整示例：

```json
{
    "cluster": {
        "discovery": { "mode": "nats" },
        "nats": {
            "prefix": "node",
            "master_node_id": "gc-master",
            "address": "nats://127.0.0.1:4222",
            "reconnect_delay": 1,
            "max_reconnects": 0,
            "request_timeout": 2,
            "user": "",
            "password": ""
        }
    }
}
```

::: tip 连接统计日志
把 `is_stats` 打开后，框架会按 `stats_interval` 周期输出 NATS 连接状况：`MaxPayload`、`InMsgs`、`OutMsgs`、`InBytes`、`OutBytes`、`Reconnects`。排查「消息发出去了但对方没收到」这类问题时很有用。
:::

跨节点 RPC 的实战例子见 [多节点集群](/examples/demo-cluster)。
