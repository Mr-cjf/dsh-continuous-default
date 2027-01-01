# dsh-continuous-default

> 让每个新会话默认开启「持续质量模式」（[dsh-continuous-mode](https://www.npmjs.com/package/dsh-continuous-mode) / Persistent mode），随时可以手动关掉。
> Turns **dsh-continuous-mode**'s persistent quality mode on by default for every new session — and lets you turn it off whenever you want.

## 它做什么 / What it does

- **自动开启（只限根会话）**：每新建一个**根会话**（宿主 `agent/created`，`source === 'startup'`），本插件通过 dsh-continuous-mode 公开的进程内注册表找到正在运行的服务，替你调用 `setEnabled(sessionId, true)`。
- **子代理 / 委派会话不自动开**：带 `session.header.origin === 'subagent'`、`session.header.delegationDepth > 0` 或 `options.subagentDepth > 0` 的子代理、Team 队员、独立复核等委派会话一律跳过，不会给它们误开持续模式（这些会话的持续模式仍由 dsh-continuous-mode 自己管理）。
- **其它情况不插手**：恢复旧会话（`resume`）、清空（`clear`）、压缩（`compact`）一律不动，不会把你在旧会话里手动关掉的开关又打开。
- **手动可关**：在 dsh-go 手机 App 里，输入框上方的状态条显示当前会话是开还是关；旁边的胶囊点一下就能切换当前会话。
- **安全空转**：没有安装 dsh-continuous-mode、服务还没起来或已经停用时，本插件什么都不做——不报错、不占位、不影响宿主启动。

- **Automatic on — root sessions only**: for every brand-new **root** session (`agent/created` with `source === 'startup'`) it looks up the running service in dsh-continuous-mode's in-process registry and calls `setEnabled(sessionId, true)` for you.
- **Delegated subagent sessions are skipped**: subagent, Team member, independent reviewer and other delegated sessions (`session.header.origin === 'subagent'`, `session.header.delegationDepth > 0` or `options.subagentDepth > 0`) are never auto-enabled; their mode stays under dsh-continuous-mode's own control.
- **Hands-off otherwise**: `resume`, `clear` and `compact` are left alone, so a session you turned off by hand stays off.
- **Manual off switch**: in the dsh-go app a strip above the composer shows the current session's state, and a chip toggles it.
- **Safe no-op**: when dsh-continuous-mode is missing, not started, or already stopped, this plugin does nothing.

## 依赖 / Requirements

| 组件 | 版本 | 说明 |
|---|---|---|
| DeepSeek Harness (`dsh`) | `>=0.4.0-alpha.1 <0.5.0-0` | 宿主 |
| `dsh-continuous-mode` | `>= 1.14.0` | 被默认开启的持续质量模式本体（含独立复核与 Team 归属） |

本插件既不打包也不修改 `dsh-continuous-mode`，它只负责在会话刚创建时帮你按下「开启」。
This package neither bundles nor patches `dsh-continuous-mode`; it only presses its ON button for you.

## 安装 / Install

```sh
# 从 npm 装进 web profile（dsh-go 手机 App 用的也是这个 profile）
dsh plugin --profile web add dsh-continuous-default

# 或者从本地目录安装（改代码 / 开发时）
dsh plugin --profile web add /path/to/dsh-continuous-default
```

从源码：

```sh
git clone https://github.com/Mr-cjf/dsh-continuous-default.git
dsh plugin --profile web add ./dsh-continuous-default
```

装好后：`package.json` 的清单改动会被自动重读；`lib/` 里的代码改动需要到 dsh-go App 的「引擎」页重启引擎才生效。

## 用法 / Usage

### 自动开启

新开一个根对话就会自动开启持续模式；子代理 / 委派会话不会自动开启。持续模式自己的规则（独立复核、轮次上限、Team 归属与让路）全部照旧，由 `dsh-continuous-mode` 负责；本插件只在根会话刚创建的那一刻把它打开。

### dsh-go 手机 App

- **状态条**（输入框上方）：`持续模式 开` / `持续模式 关`（英文界面显示 `Persistent on` / `Persistent off`）。每 5 秒重新读一次当前会话的开关状态，点一下会提示当前状态。
- **胶囊**（输入框上方）：`切换持续模式`（英文界面显示 `Persistent`）。点一下切换当前会话的开 / 关，切完给一行提示。

### 手动关闭

- dsh-go：点上面的胶囊，或者用持续模式自己的开关。
- Web / 桌面端：用 dsh-continuous-mode 自带的入口关闭。
- 关掉之后，这个会话不会再被本插件自动打开；下一个**新会话**依旧默认开启。

## 卸载 / Uninstall

```sh
dsh plugin --profile web remove dsh-continuous-default
```

已经开着的会话保持开启（那是 dsh-continuous-mode 自己的状态）；卸载只让「新会话默认开」这个动作消失。

## 限制 / Limitations

- **只对新会话生效**（`agent/created` 且 `source === 'startup'`）。`resume` / `clear` / `compact` 时不会自动开启，这是有意为之。
- **只自动开根会话**：判定依据是会话头 `origin === 'subagent'`、`delegationDepth > 0`，或 Agent 选项 `subagentDepth > 0`（与 `dsh-continuous-mode` 的 `isDelegatedAgent` 同口径，判断不看 id 前缀，因为根会话也可能是裸 UUID）。字段缺失或读取失败时按根会话处理，保证正常新会话不被漏开；子代理会话仍需手动开启。
- **依赖版本契约**：自动开启读取的是 `dsh-continuous-mode` 的进程内注册表 `globalThis[Symbol.for('dsh.continuous-mode.ownership.v1')]`（1.14.0 起提供）。对方以后改掉这段契约，本插件会安静地失效——此时状态条显示「持续模式 未安装」。
- **需要独立复核可用**：`dsh-continuous-mode` 在原生独立 reviewer 不可用时会拒绝开启（`supportsBlindReview()` 失败即抛错）。这种情况下本插件只记一条警告，不会开启，也不会连累新会话建立。
- **会话必须还活着**：自动开启发生在 `agent/created`，理论上 Agent 已活跃；若此时 `setEnabled` 报「session is not active」，同样只记警告。
- **状态条有轮询延迟**：每 5 秒重新读一次。在 Web 界面里手动关掉后，dsh-go 的状态条最多 5 秒后才更新。
- **界面只在 dsh-go 里**：Web / 桌面端只有自动开启，没有额外按钮（用持续模式自己的入口即可）。

## 许可 / License

[MIT](./LICENSE) © 2026 Mr-cjf
