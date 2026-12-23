# etcd 组件

基于 etcd 的 lease + watch 实现分布式节点发现：节点注册到 etcd 并定期续租，断线自动重连，成员变更实时通知到各个节点。

## 安装

当前组件版本 **v1.8.2**，依赖 cherry v1.8.2、Go >= 1.26。

```bash
go get github.com/cherry-game/components/etcd@latest
```

## 注册组件

etcd 是独立模块，不会自动注册；必须在 `Application.Startup()` 之前手工注册：

```go
import (
	"github.com/cherry-game/cherry"
	cherryDiscovery "github.com/cherry-game/cherry/net/discovery"
	cherryETCD "github.com/cherry-game/components/etcd"
)

func main() {
	app := cherry.Configure("./config/profile.json", "game-1", false, cherry.Cluster)

	// 把 etcd 发现服务实现注册到框架
	cherryDiscovery.Register(cherryETCD.New())

	app.Startup()
}
```

也可以使用 builder 方法（内部同样调用 `cherryDiscovery.Register`）：

```go
app := cherry.Configure(path, nodeID, false, cherry.Cluster)
app.SetDiscovery(cherryETCD.New())
app.Startup()
```

`Startup()` 会根据 `cluster.discovery.mode` 的值，从注册表里查出对应的实现；设为 `etcd` 才会选到本组件。

## 配置

需要同时配置发现服务模式和 etcd 连接参数：

```json
{
    "cluster": {
        "discovery": {
            "mode": "etcd"
        },
        "etcd": {
            "end_points": "dev.com:2379,dev1.com:2379",
            "prefix": "cherry",
            "ttl": 3,
            "dial_timeout_second": 1,
            "op_timeout": 5,
            "retry_wait": 3,
            "user": "",
            "password": ""
        }
    }
}
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `end_points` | string | — | etcd 端点，**多个用英文逗号分隔** |
| `prefix` | string | `cherry` | etcd 命名空间前缀 |
| `ttl` | int | `3` | lease TTL（秒） |
| `dial_timeout_second` | int | `1` | 连接超时（秒） |
| `op_timeout` | int | `5` | Grant / Put / Get 等操作超时（秒） |
| `retry_wait` | int | `3` | 断线重连的轮询间隔（秒） |
| `user` | string | `""` | etcd 用户名 |
| `password` | string | `""` | etcd 密码 |

::: warning 旧版配置字段已废弃
如果你从早期版本升级，注意这几个字段**当前代码完全不读取**，写在配置里不会生效，应当删除：

- ~~`dial_timeout`~~ → 改用 `dial_timeout_second`
- ~~`dial_keep_alive_time`~~ → 已移除
- ~~`dial_keep_alive_timeout`~~ → 已移除
:::

节点在 etcd 中的 key 为 `prefix` 命名空间下的 `/cherry/node/<nodeID>`；value 是成员对象的 JSON（`nodeID`、`nodeType`、`settings`、`heartbeatTimeout`，不包含地址字段）。

## 运行机制

- `Init()`：读取 `cluster.etcd` 配置，构建 etcd 客户端（只构建一次，之后断线重连复用），并把本节点加入本地成员表
- `OnRunning()`：启动后台 `runLoop`，轮询建立会话：申请 lease → 写入自身成员（`Put` + lease）→ 拉取已存在成员快照并合并本地表 → 从快照 revision + 1 开始 watch
- keepalive 通道断开或 watch 异常时取消当前 session，等待下一次轮询重连；重连后的快照会补齐断线期间错过的成员变化
- `UpdateSetting(s)`：先更新本地成员并通知本地 listener，在存在有效 lease 时把最新成员同步写入 etcd；没有会话时只保留本地副本，等重新注册时一并写入
- `OnStop()`：取消后台循环并等待清理完成：删除 etcd 中的自身 key → 取消 session → 关闭客户端

## 使用发现服务

etcd 组件实现的是标准的 `IDiscovery` 接口，业务代码用法和其它模式完全一致：

```go
discovery := app.Discovery()

// 查询成员
games := discovery.ListByType("game")
member, ok := discovery.GetMember("game-1")
randomGate, ok := discovery.Random("gate")

// settings 变更会自动同步到 etcd 并广播
discovery.UpdateSetting("region", "us-east")
discovery.UpdateSettings(map[string]string{"region": "us-east", "zone": "a"})

// 成员变更监听
discovery.OnAddMember(func(member cfacade.IMember) {
	clog.Infof("节点加入: %s", member.GetNodeID())
})
discovery.OnRemoveMember(func(member cfacade.IMember) {
	clog.Infof("节点离开: %s", member.GetNodeID())
})
```

完整的接口说明见 [通信 & 集群 - 发现服务](/core/cluster#发现服务)。

## API

| 方法 | 说明 |
|------|------|
| `New() *Component` | 创建组件 |
| `Mode() string` | 返回 `"etcd"` |
| `UpdateSetting(key, value string)` | 更新单个 setting 并同步到 etcd |
| `UpdateSettings(setting map[string]string)` | 批量更新并同步 |

成员查询、监听等方法继承自内嵌的 `ComponentDefault`：`Map`、`ListByType`、`Random`、`GetMember`、`OnAddMember`、`OnUpdateMember`、`OnRemoveMember`，以及 v1.8.2 新增的 `OnConnect` / `OnDisconnect` / `OnReconnect`。

::: tip 连接状态事件
etcd 组件内嵌 `ComponentDefault`，自动继承了 v1.8.2 新增的三个连接状态监听方法，接口上已满足 `IDiscovery`；但当前版本组件尚未上报连接事实，etcd 模式下 `OnConnect` / `OnDisconnect` / `OnReconnect` 回调暂不会触发。其他模式（`default` / `nats`）已支持，详见 [连接状态事件](/core/cluster#连接状态事件-v1-8-2)。
:::

## 外部依赖

需要部署 etcd v3 集群：

- `go.etcd.io/etcd/client/v3` v3.5.9
- Go >= 1.26

etcd 客户端的连接只在 `Init()` 时构建一次，后续断线重连复用同一连接。
