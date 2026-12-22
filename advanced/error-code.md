# 错误码

Cherry 的「错误」分两条独立的线，不要混用：

| | 包 | 用途 | 取值范围 |
|---|---|---|---|
| **状态码** | `github.com/cherry-game/cherry/code` | 框架内部与业务返回给客户端的**数值**状态 | `int32` |
| **error** | `github.com/cherry-game/cherry/error` | Go 原生 `error`，用于函数返回值的错误传递 | — |

状态码是给客户端看的，`error` 是给 Go 代码看的。

## 状态码

```
import ccode "github.com/cherry-game/cherry/code"
```

### 框架状态码

框架自己会产生这些码，覆盖会话、RPC、Actor 三类失败：

| 码 | 常量 | 含义 |
|----|------|------|
| 0 | `OK` | 成功 |
| 10 | `SessionUIDNotBind` | session 未绑定 UID |
| 11 | `DiscoveryNotFoundNode` | 发现服务中找不到目标节点 |
| 12 | `NodeRequestError` | 节点请求失败 |
| 20 | `RPCNetError` | 网络错误 |
| 21 | `RPCUnmarshalError` | 反序列化错误 |
| 22 | `RPCMarshalError` | 序列化错误 |
| 23 | `RPCRemoteExecuteError` | 远程方法执行出错 |
| 24 | `ActorPathIsNil` | 目标 path 为空 |
| 25 | `ActorFuncNameError` | 函数名非法 |
| 26 | `ActorConvertPathError` | path 解析失败 |
| 27 | `ActorMarshalError` | 参数序列化失败 |
| 28 | `ActorUnmarshalError` | 参数反序列化失败 |
| 29 | `ActorInvokeResultIsNil` | invoke 结果为 nil |
| 30 | `ActorSourceEqualTarget` | 源与目标相同 |
| 31 | `ActorPublishRemoteError` | 远程 publish 失败 |
| 32 | `ActorChildIDNotFound` | 子 Actor ID 未找到 |
| 33 | `ActorCallTimeout` | 调用超时 |
| 34 | `ActorIDIsNil` | Actor ID 为空 |
| 35 | `ActorNotFound` | Actor 未找到 |
| 36 | `ActorInvokeRemoteError` | 远程 invoke 失败 |
| 37 | `ActorResponseIsError` | 响应是 error |
| 38 | `ActorChildCallParent` | 子 Actor 不能同步调用父 Actor |
| 39 | `ActorMessageIsNil` | 消息为 nil |
| 40 | `ActorStopped` | Actor 正在停止或已停止 |
| 41 | `ActorSystemStopped` | Actor 系统已停止 |
| 42 | `ActorForbiddenCreateChild` | 不允许创建子 Actor（如子 Actor 创建孙 Actor） |

判定辅助函数：

```go
ccode.IsOK(code)   // code == 0
ccode.IsFail(code) // code != 0
```

::: tip 状态码从哪来
`Call` / `CallWait` / `CallType` 的返回值就是这些码：

```go
code := actor.CallWait(targetPath, "funcName", arg, &reply)
if ccode.IsFail(code) {
	clog.Warnf("调用失败, code = %d", code)
}
```
:::

### 业务状态码

业务码由你自己定义，和框架码**不重叠**即可（框架占用 0–42）。示例项目把业务码放在 `internal/code`：

```go
const (
	OK = 0
	Error = 1

	PIDError = 100

	LoginError = 201
	AccountAuthFail = 202
	AccountBindFail = 203
	AccountTokenValidateFail = 204
	AccountNameIsExist = 205
	AccountRegisterError = 206
	AccountGetFail = 207

	PlayerDenyLogin = 301
	// ...
	PlayerIDError = 306
)
```

::: warning 两套码共用一个 int32
框架码和业务码用的是同一个 `int32` 字段，靠**取值不重叠**来区分。业务码从 100 起就是为此。`IsOK` 只判断 `== 0`，所以两者可以混用同一个判定函数。
:::

### 返回状态码给客户端

在 Actor 里用 `ResponseCode`：

```go
func (p *ActorPlayer) enter(session *cproto.Session, req *pb.EnterRequest) {
	newPlayerTable, errCode := db.CreatePlayer(session, req.PlayerName, serverId, row)
	if code.IsFail(errCode) {
		p.ResponseCode(session, errCode) // 把业务码回给客户端
		return
	}
	// ...
}
```

在连接层（gate 网关）用 Agent 的版本，第三个参数标记「这是错误响应」：

```go
userToken, errCode := p.validateToken(req.Token)
if code.IsFail(errCode) {
	agent.Response(session, errCode)
	return
}

sdkRow := data.SdkConfig.Get(userToken.PID)
if sdkRow == nil {
	agent.ResponseCode(session, code.PIDError, true) // true = 错误响应
	return
}
```

::: warning ResponseCode 的第三个参数是 isError
两个同名方法签名不同，容易记错：

```go
// Actor 内（pomelo.ActorBase）—— 没有第三个参数
func (p *ActorBase) ResponseCode(session *cproto.Session, statusCode int32)

// 连接层（pomelo.Agent）—— 可变参数，标记错误响应
func (a *Agent) ResponseCode(session *cproto.Session, statusCode int32, isError ...bool)
```

踢下线是**另一个方法**：`Agent.Kick(reason, closed)`。
:::

### 状态码怎么传到客户端

框架在 pomelo 层做分流：`OK` 走正常响应，非 `OK` 会把状态码塞进响应的 `Code` 字段并标记为错误：

```go
// pomelo.AgentActor 的 response 处理（默认已注册到 response 函数名）
func (p *AgentActor) response(rsp *cproto.PomeloResponse) {
	if ccode.IsOK(rsp.Code) {
		p.agent.ResponseMID(rsp.Mid, rsp.Data, false)
	} else {
		p.agent.ResponseMID(rsp.Mid, &cproto.Response{Code: rsp.Code}, true)
	}
}
```

客户端拿到的是 `{ code: <状态码>, data: ... }` 结构。

### 状态码文案表

数值状态码对玩家不友好，示例项目用一份配表做「码 → 文案」映射，由 [data-config 组件](/core/data-config) 加载：

```json
[
    { "code": 0,   "message": "ok" },
    { "code": 100, "message": "pid 错误" },
    { "code": 201, "message": "登录异常" },
    { "code": 204, "message": "token 校验失败" }
]
```

加载后注册进业务码包，HTTP 层用它渲染响应：

```go
func RenderResult(c *cherryGin.Context, statusCode int32, data ...any) {
	result := NewDataResult(statusCode) // 内部用 GetMessage(code) 填 message
	c.JSON200(result)
}
```

查不到文案时 `GetMessage` 返回空字符串。

## error 包

```
import cerr "github.com/cherry-game/cherry/error"
```

### 构造错误

基础构造函数：

```go
func Error(text string) error                              // 同 errors.New
func Errorf(format string, a ...interface{}) error         // 格式化，支持 %w
func Wrap(err error, text string) error                    // 包装，产物形如 err:<err>, text:<text>
func Wrapf(err error, format string, a ...interface{}) error
func NewCodeError(text string, code int32) error           // 携带远端响应状态码的 *CodeError
```

::: warning 没有 cerr.New
这个包**没有** `New` 函数，别写成 `cerr.New("...")`，用 `cerr.Error("...")`。
:::

```go
return cerr.Error("配置缺失")
return cerr.Errorf("节点 %s 未找到", nodeID)
return cerr.Wrap(err, "读取配表失败")
```

### 常量错误（用 errors.Is 判断）

框架把无参数的常用错误定义为常量哨兵值：

**路由 / 消息**

| 变量 | 含义 |
|------|------|
| `RouteFieldCantEmpty` | 路由字段为空 |
| `RouteInvalid` | 路由格式非法（段数不为 3 等） |
| `MessageWrongType` | 消息类型错误 |
| `MessageInvalid` | 消息非法 |
| `MessageRouteNotFound` | 路由未在字典中找到 |

**数据包**

| 变量 | 含义 |
|------|------|
| `PacketWrongType` | 包类型错误 |
| `PacketSizeExceed` | 包大小超限 |
| `PacketConnectClosed` | 连接已关闭 |
| `PacketInvalidHeader` | 包头非法 |
| `PacketMsgSmallerThanExpected` | 收到的数据少于预期 |

**Actor / 其它**

| 变量 | 含义 |
|------|------|
| `ActorInvokeFuncNotFound` | Actor 处理函数不存在（`On*InvokeError` 回调会收到） |
| `FuncIsNil` / `FuncTypeError` | 反射调用相关 |
| `ProtobufWrongValueType` | protobuf 值类型错误 |

用 `errors.Is` 判断：

```go
if errors.Is(err, cerr.PacketSizeExceed) {
	clog.Warn("客户端发来的包超限")
}
```

### 类型化错误（用 errors.As 判断）

`v1.8.x` 起集群、Actor 调用失败等改为**类型化错误**，携带上下文并支持 `Unwrap`：

| 类型 | 关键字段 / 含义 |
|------|-----------------|
| `*ActorPathError` | Actor 路径非法 |
| `*ActorCallTargetIsNilError` | Call 目标路径为空 |
| `*ActorCallFuncNameEmptyError` | Call 函数名为空 |
| `*ActorInvokeAppNilError` | 处理函数执行时 Application 为 nil |
| `*ActorInvokeEncodeArgsError` | 参数解码失败 / 参数越界 / Args 不是字节（`Unwrap` 暴露底层错误） |
| `*ActorInvokePanicError` | 处理函数 panic（`Value` 为恢复值） |
| `*ClusterNodeNotFoundError` | 发现服务找不到目标节点 |
| `*ClusterNodeTypeIsNilError` | 目标节点类型为空 |
| `*ClusterNodeTypeNotFoundError` | 该节点类型下无成员 |
| `*ClusterMarshalError` / `*ClusterUnmarshalError` | 集群包序列化 / 反序列化失败 |
| `*ClusterPublishError` / `*ClusterRequestError` | 发布 / 请求失败（`Unwrap` 暴露底层 NATS 错误） |
| `*CodeError` | 携带远端状态码（`Code`）— `CallWait` 跨节点返回失败时保留状态码 |
| `*NATSConnNilError` / `*NATSReplySubjectEmptyError` / `*NATSSubscribeError` / `*NATSPublishError` / `*NATSRequestError` / `*NATSRequestTimeoutError` | NATS 连接与请求相关底层错误 |

```go
var nodeErr *cerr.ClusterNodeNotFoundError
if errors.As(err, &nodeErr) {
	clog.Warnf("节点未找到: %s", nodeErr.NodeID)
}

var codeErr *cerr.CodeError
if errors.As(err, &codeErr) {
	// 远端返回的业务/框架状态码
	_ = codeErr.Code
}

// Actor invoke 错误回调里的判断
var panicErr *cerr.ActorInvokePanicError
if errors.As(err, &panicErr) { ... }
```

## 排查建议

| 现象 | 可能是 |
|------|--------|
| 客户端收到 `code = 10` | 消息在登录前就发出，session 还没绑定 UID |
| `code = 35`（`ActorNotFound`） | Actor 路径写错，或目标 Actor 还没创建 |
| `code = 33`（`ActorCallTimeout`） | 目标 Actor 处理超时，默认 3 秒，见 [Actor 模型](/core/actor-model) |
| `code = 11` | 目标节点没启动，或 master 没先启动导致发现服务里没有它 |
| 包超限 | 见 [网络数据包 - 包大小限制](/core/net-packet#包大小限制) |
