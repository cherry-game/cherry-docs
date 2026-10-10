# 安装开发工具

优先使用你熟悉的开发工具。

## Visual Studio Code

免费、可配置性强。

**1. 安装 Go 工具集**

按 `Shift + Ctrl/Cmd + P`，输入 `Go: Install/Update Tools`，勾选所有项后确认。

**2. 安装插件**

点击侧边栏的「扩展」进入插件市场：

- 搜索 `Go`，安装 `Go Team at Google` 发布的插件
- 搜索 `Tooltitude for Go`，安装 `Tooltitude Team` 发布的插件

**3. 调试配置**

示例仓库已经准备好五个节点的调试配置，可以直接参考：

- [examples/.vscode/launch.json](https://github.com/cherry-game/examples/blob/master/.vscode/launch.json)

配置好后在「运行和调试」面板就能看到 `demo-chat`、`demo-gorm`、`gc-master`、`gc-center`、`gc-web-1`、`gc-gate-1`、`gc-game-10001` 等启动项。

## GoLand

收费，但易用性好。

推荐使用 [GoLand](https://www.jetbrains.com/go/) 进行开发，编码和调试都很方便。

调试多节点示例时，在 `Run/Debug Configurations` 里配置 `Program arguments`：

```
master --path=./config/demo-cluster.json --node=gc-master
```

五个节点各配一个，分别填 `master` / `center` / `web` / `gate` / `game` 作为第一个参数。

## 可选：查看 NATS 消息

开发集群功能时，用 [nats CLI](https://github.com/nats-io/natscli) 可以订阅 subject 观察节点间消息：

```bash
nats sub "cherry.>"
```

对应 Cherry 的 subject 命名规则见 [通信 & 集群](/core/cluster#nats-subject-格式)。
