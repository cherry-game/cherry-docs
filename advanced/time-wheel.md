# 时间轮（extend/time_wheel）

`extend/time_wheel` 是框架自带的高性能定时器实现：**5 层分级时间轮**，单驱动 goroutine、无锁，用来支撑 Actor 系统的全局[定时器](/core/actor-model#定时器)，也可以脱离框架单独使用。

```go
import ctimeWheel "github.com/cherry-game/cherry/extend/time_wheel"
```

## 为什么用时间轮

大量定时任务如果每个都用 `time.Timer` / `time.AfterFunc`，会带来大量 goroutine 与堆操作；时间轮把同一时间范围内的任务挂在固定槽位上，由单个驱动 goroutine 按固定 tick 推进，**新增 / 删除定时器是 O(1)**，适合 Actor 定时器、心跳、刷新、延迟队列这类大量短中期定时场景。

## 架构

```
                    ┌──────────────────────────────────────────┐
                    │          TimeWheel（单驱动 goroutine）     │
  任意 goroutine ──▶│  submitCh (MPSC, cap=4096)               │
   NewTimer/AddTimer│      │  add / remove / next 指令          │
   RemoveTimer      │      ▼                                    │
                    │  near[256]   ── 1 tick 精度（2^8）         │
                    │  t[0][64]    ── 2^14 ticks                │
                    │  t[1][64]    ── 2^20 ticks                │
                    │  t[2][64]    ── 2^26 ticks                │
                    │  t[3][64]    ── 2^32 ticks（上限）         │
                    │      │ ticker.C 每次推进并 cascade 降层    │
                    │      ▼                                    │
                    │  dispatch：到期节点同步回调 cb()           │
                    └──────────────────────────────────────────┘
```

- **槽位几何**：`near` 层 256 槽（1 tick 精度），其余 4 层各 64 槽（`t[0]`~`t[3]`），共 512 槽
- **最大可表达延迟**：`2^32` ticks。默认 10ms tick 约 **497 天**，1ms tick 约 **49 天**；超过会回绕到错误槽位并提前触发，请控制延迟在上限内
- **驱动方式**：单个 goroutine + 固定 `time.Ticker` 推进（不是 sleep 到最近到期时间），空闲时也会按 tick 唤醒，10ms tick 下开销可忽略
- **提交队列**：MPSC 指令通道（容量 4096），`add` / `remove` / `next` 指令由驱动 goroutine 独占修改槽位与 `nodeMap`
- **节点**：`timerNode` 与其 `Timer` 句柄 1:1，**没有对象池**，句柄释放后由 GC 回收
- **回调执行**：在驱动 goroutine 中同步执行 `dispatch`，所以回调必须**轻量**；业务重逻辑应通过 Actor 定时器（回调只是把 timerID 推入 Actor 队列）执行

## 快速使用

```go
// 创建（tick < 1ms 会回落到默认 10ms 并打印 warning）
tw := ctimeWheel.NewTimeWheel(10 * time.Millisecond)
// 预分配 nodeMap 容量，量大时使用
tw := ctimeWheel.NewTimeWheelWithHint(10*time.Millisecond, 1024)

tw.Start()
defer tw.Stop() // Stop 是终态：不可重启，需要时新建时间轮

// 周期定时器（once = false）
timer := tw.AddTimer(5*time.Second, func() {
	// 每 5 秒在时间轮驱动 goroutine 上执行
}, false)

// 一次性定时器（once = true）
tw.AddTimer(1*time.Second, fn, true)

// 按调度规则（每天 04:00:00）
tw.AddScheduleTimer(&ctimeWheel.FixedDateSchedule{
	Hour: 4, Minute: 0, Second: 0,
}, func() {
	// ...
})

// 使用句柄控制
timer.SetNext(func() time.Duration {
	return time.Duration(rand.Intn(10)+1) * time.Second // 每次触发后动态计算下次间隔
})
timer.Stop()           // 立即取消：返回后不会再启动新回调
timer.IsRunning()
timer.IsOnce()
timer.ID()

tw.RemoveTimer(timer.ID()) // 按 id 移除（异步，已进入 dispatch 的回调仍可能触发一次）
tw.ActiveCount()           // 当前活动定时器数量
```

不立即启动时也可以先创建句柄再手动 `Start()`：

```go
t := tw.NewTimer(3*time.Second, fn, true)   // 未启动
t.Start()                                    // 启动（一次性定时器仍只触发一次）

st := tw.NewScheduleTimer(&ctimeWheel.EverySchedule{Interval: time.Minute}, fn)
st.Start()
if !st.Scheduled() {
	// scheduler 没有给出下一次触发时间（例如 EverySchedule.Interval <= 0）
}
```

## 调度器（Scheduler）

```go
type Scheduler interface {
	Next(time.Time) time.Time // 返回给定时间之后的下一次执行时间；返回零值表示不再调度
}
```

内置两种：

| 调度器 | 说明 |
|--------|------|
| `EverySchedule{Interval}` | 固定间隔；`Interval <= 0` 时 `Next` 返回零值，不再调度 |
| `FixedDateSchedule{Hour, Minute, Second}` | 固定时刻。`Hour >= 0` 时每天该时刻执行；`Hour < 0` 时按 `Minute/Second` 每小时执行（用于 `AddFixedMinute` 场景） |

自定义调度器示例（例如只在工作日执行）：

```go
type WorkdaySchedule struct{ Hour, Minute int }

func (s *WorkdaySchedule) Next(prev time.Time) time.Time {
	next := time.Date(prev.Year(), prev.Month(), prev.Day(), s.Hour, s.Minute, 0, 0, prev.Location())
	if !next.After(prev) {
		next = next.AddDate(0, 0, 1)
	}
	for next.Weekday() == time.Saturday || next.Weekday() == time.Sunday {
		next = next.AddDate(0, 0, 1)
	}
	return next
}
```

`FixedDateSchedule` 使用本地时钟（`AddScheduleTimer` 以 `time.Now()` 计算第一次触发）；`Next` 返回零值时 `AddScheduleTimer` 不创建定时器并返回 nil。

## 并发与生命周期约定

| 操作 | 约定 |
|------|------|
| `NewTimeWheel` / `NewTimeWheelWithHint` | 任意 goroutine；`tick < 1ms` 回落到 `DefaultTick=10ms` |
| `Start()` / `Stop()` | **生命周期方法**：必须由调用方在单个 goroutine 中串行调用（内部不做同步）；`Start` 幂等；`Stop` 幂等且**终态**，已停止后 `Start` 是 no-op |
| `AddTimer` / `NewTimer` / `AddScheduleTimer` / `RemoveTimer` | `submitAdd` / `submitRemove` 线程安全，可被任意数量 goroutine 并发调用；队列满时在驱动 goroutine 卡住的情况下会阻塞 |
| `Timer` 句柄（`Start` / `Stop` / `SetNext` / `Clear`） | **非并发安全**：必须由创建它的同一 goroutine 驱动 |
| `Timer.Stop()` | 立即生效：原子清除节点 running 标记，返回后不会再启动新回调；**已经执行中的回调不会被中断**；移除指令随后入队 |
| `RemoveTimer(id)` | 异步：移除指令入队，已进入 dispatch 的回调仍可能触发一次；需要立即取消请用句柄 `Stop()` |
| `SetNext(fn)` | 周期定时器每次触发后由驱动 goroutine 计算下次延迟，返回 `<= 0` 停止；一次性定时器只计算一次触发延迟；`nil` 恢复固定间隔；**对 schedule 驱动定时器无效（警告并忽略）**；`nextFunc` 内的 panic 会被捕获并告警 |
| 驱动 goroutine 回调 | 回调在驱动 goroutine 中同步执行，不能阻塞；回调内不要再 `Start`/`Stop` 时间轮 |
| 停止后提交 | `Stop` 之后 pending 与后续 `submitAdd` / `submitRemove` / `submitNext` 直接返回/丢弃，不阻塞 |
| panic | `nextFunc` 由驱动 goroutine 经 `cutils.Try` 调用，panic 会被捕获并告警；回调 `cb` 与 `Scheduler.Next` 的 panic 不由时间轮恢复（由使用方保证，或使用上层 Actor 定时器） |

## 与 Actor 定时器的关系

框架的 `ActorSystem` 持有一个全局 `TimeWheel`（默认 tick 10ms、nodeMap 预分配提示 1024，可用 `app.SetActorOptions(cactor.WithTimerTick(...), cactor.WithTimerHint(...))` 在启动前调整；随 `actorSystem` 启动/停止）。Actor 的 `p.Timer()` 就是它的封装：

```
业务回调 fn
   │  时间轮到点时：驱动 goroutine 只做 p.Push(timerID)（push 到 Actor 的 timer 队列）
   ▼
Actor goroutine：Pop timerID → 调用 fn()
```

| | `extend/time_wheel` 直接使用 | Actor 的 `Timer()`（推荐业务使用） |
|---|---|---|
| 回调线程 | 时间轮驱动 goroutine | 所属 Actor 的 goroutine（串行） |
| 能否访问 Actor 内部状态 | 不能直接访问（需自行同步） | 可安全访问，无需加锁 |
| panic 保护 | 不保证（`nextFunc` 除外） | 框架 recover 并记录日志 |
| 生命周期 | 自行 `Start`/`Stop` | 随 Actor 退出自动清理（`RemoveAll`） |
| 典型用途 | 框架内部、独立工具、非 Actor 场景 | 业务定时任务、维护单 Actor 状态 |

```go
// 推荐：在 Actor 内使用
p.Timer().Add(5*time.Second, p.refresh)        // 周期
p.Timer().AddOnce(1*time.Second, p.initOnce)   // 单次
p.Timer().AddFixedHour(5, 0, 0, p.dailyJob)    // 每天 05:00:00
p.Timer().AddFixedMinute(0, 0, p.hourlyJob)    // 每小时 00:00
p.Timer().AddSchedule(mySchedule, p.job)       // 自定义 Scheduler
```

## 注意事项

- **延迟上限**：单次最大延迟 `2^32` ticks（默认 tick 下约 497 天），超长延迟请拆成多次调度
- **固定 tick 轮询**：即使没有到期任务，驱动 goroutine 也按 tick 唤醒
- **回调要轻**：时间轮回调阻塞会拖慢同一时间轮上的所有定时器；业务优先用 Actor 定时器或把工作投递出去
- **Timer 句柄单 goroutine**：不要在多个 goroutine 间共享同一个 `*Timer` 句柄调用 `Start/Stop/SetNext`
- **Stop 不可重启**：时间轮停止后不能再次 `Start`，重新创建即可
- **动态间隔**：`SetNext` 只对间隔型定时器有效；`AddScheduleTimer` 创建的调度型定时器调用 `SetNext` 会被忽略并打印 warning

回到 [扩展包总览](/advanced/extend#时间轮-—-extend-time-wheel)。
