# 安装 Go

Cherry 要求 **Go >= 1.26**（框架与组件的 `go.mod` 均声明 `go 1.26.0`）。

## 任选一种安装方式

- 官方安装包：https://golang.google.cn/dl/
- 国内镜像包：https://studygolang.com/dl
- Homebrew：`brew install go`
- 多版本管理工具：https://github.com/voidint/g

## 设置代理

国内网络环境下建议配置 GOPROXY：

```bash
go env -w GOPROXY=https://goproxy.cn,direct
```

## 验证安装

```bash
go version   # 确认版本 >= 1.26
go env       # 查看环境参数
```

::: warning 版本要求已经提高
从 cherry **v1.8.0** 起，框架和组件的 `go.mod` 都声明 `go 1.26.0`（v1.7.x 及更早为 `go 1.24.0`）。用 1.24 或更旧的工具链无法编译 v1.8.x。
:::

## 本地多仓联调（go.work）

同时修改框架（cherry）与组件（components）时，推荐在工作目录使用 `go.work` + `replace` 指向本地目录，避免每次都要 `replace` 到版本 tag：

```bash
go work init
go work use ./cherry ./components/cron ./components/gorm
```

或者在 `go.mod` 里加 `replace github.com/cherry-game/cherry => ../cherry` 指向本地检出。
