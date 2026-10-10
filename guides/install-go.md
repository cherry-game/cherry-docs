# 安装 Go

Cherry 要求 **Go >= 1.24**（框架 `go.mod` 声明 `go 1.24.0`）。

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
go version   # 确认版本 >= 1.24
go env       # 查看环境参数
```

::: warning 版本要求已经提高
早期文档写的「1.18 及以上」已过时。当前框架与组件的 `go.mod` 都声明 `go 1.24.0`，用 1.18 无法编译。
:::
