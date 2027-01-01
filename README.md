# dsh-continuous-default

> 让每个新会话默认开启「持续质量模式」（[dsh-continuous-mode](https://www.npmjs.com/package/dsh-continuous-mode) / Persistent mode），随时可以手动关掉。
> Turns **dsh-continuous-mode**'s persistent quality mode on by default for every new session — and lets you turn it off whenever you want.

## 它做什么 / What it does

- **自动开启（只限根会话）**：每新建一个**根会话**（宿主 `agent/created`，`source === 'startup'`），本插件通过 dsh-continuous-mode 公开的进程内注册表找到正在运行的服务，替你调用 `setEnabled(sessionId, true)`。
- **子代理 / 委派会话不自动开**：带 `session.header.origin === 'subagent'`、`session.header.delegationDepth > 0` 或 `options.subagentDepth > 0` 的子代理、Team 队员、独立复核等委派会话一律跳过，不会给它们误开持续模式（这些会话的持续模式仍由 dsh-continuous-mode 自己管理）。
- **启动自愈（1.0.2 起）**：宿主加载本插件时，把 `dsh-continuous-mode` 的 `state.json` 里历史遗留的被误开子代理记录（裸 UUID、且记录里没有任何你自己的持续模式状态）清一次，再让对方的 `persist()` 把结果写回磁盘。只清一次，之后不再动手。
- **其它情况不插手**：恢复旧会话（`resume`）、清空（`clear`）、压缩（`compact`）一律不动，不会把你在旧会话里手动关掉的开关又打开。
- **手动可关**：在 dsh-go 手机 App 里，输入框上方的状态条显示当前会话是开还是关；旁边的胶囊点一下就能切换当前会话。新对话页（还没发消息的草稿态）状态条显示「新对话将默认持续模式」，点状态条或胶囊都只提示「发送一条消息后会自动开启持续模式，无需切换」（1.0.4 起两者一致），不会催你先打开一个对话。
- **对话进行中也看得见（1.0.5 起）**：生成中 App 会收起输入框上方那一块（状态条、胶囊都暂时看不到），所以本插件另放了两个一直在的原生位置——聊天页**顶栏按钮**（点一下提示「持续模式：开 / 关」）和**会话列表徽标**（给已开启持续模式的会话打标，一眼看出哪些对话是持续模式）。
- **安全空转**：没有安装 dsh-continuous-mode、服务还没起来或已经停用时，本插件什么都不做——不报错、不占位、不影响宿主启动。

- **Automatic on — root sessions only**: for every brand-new **root** session (`agent/created` with `source === 'startup'`) it looks up the running service in dsh-continuous-mode's in-process registry and calls `setEnabled(sessionId, true)` for you.
- **Delegated subagent sessions are skipped**: subagent, Team member, independent reviewer and other delegated sessions (`session.header.origin === 'subagent'`, `session.header.delegationDepth > 0` or `options.subagentDepth > 0`) are never auto-enabled; their mode stays under dsh-continuous-mode's own control.
- **Startup self-heal (since 1.0.2)**: on host load it sweeps the legacy records of subagent sessions that older builds turned on by mistake (bare UUID ids, no persistent-mode state of your own) out of `dsh-continuous-mode`'s `state.json`, and lets that service persist the result through its own `persist()`. It runs once and then stays out of the way.
- **Hands-off otherwise**: `resume`, `clear` and `compact` are left alone, so a session you turned off by hand stays off.
- **Manual off switch**: in the dsh-go app a strip above the composer shows the current session's state, and a chip toggles it. On the new-chat page (a draft with no session yet) the strip reads "New chats default on", and tapping either the strip or the chip just says continuous mode turns on once you send — it never asks you to open a conversation first.
- **Visible while a reply is generating (since 1.0.5)**: the app hides the area above the composer while it generates, so the strip and chip are out of sight. This plugin therefore also uses two spots that stay visible — a **chat header button** (tapping it toasts "Persistent mode: on / off") and a **session-list badge** (marking every session that has persistent mode on).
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

### 启动自愈（清理遗留子代理记录）

1.0.1 之前，本插件会把子代理 / 委派会话也自动开成持续模式，这些误开的会话在 `state.json` 里留下了裸 UUID 记录（运行中手改会被 dsh-continuous-mode 的下一次写盘覆盖）。1.0.2 起，宿主每次加载本插件时会做一次清理：

- **判据**：sessionId 是裸 UUID（`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`），且 `records` 里的记录不带 `goalId` / `teamRestore` / `effortRestore`。
- **范围**：`records`（Map）、`suppressed`（Set）、`lastStops`（Map）三处；`pendingTeamRestores` 不动，免得打断还没做完的 Team 归属恢复。
- **保留**：所有 `session-` 开头的根会话、`quality-review-…` 复核会话，以及带 `goalId` / `teamRestore` / `effortRestore` 的 UUID 会话（它们在 `suppressed` / `lastStops` 里的条目也一起保留）。
- **写回**：清理后调用 dsh-continuous-mode 自己的 `persist()`（串行在它的 `writeChain` 上，整体重建 `state.json` 再原子替换），不会和对方自己的写盘互相踩。
- **只跑一次**：拿到服务并清理成功后就封闭，不再重复。

清理成功时会在宿主日志里留一条 `[dsh-continuous-default] cleaned N legacy delegated record(s): records=…, suppressed=…, lastStops=…`。

### dsh-go 手机 App

- **状态条**（输入框上方）：`持续模式 开` / `持续模式 关`（英文界面显示 `Persistent on` / `Persistent off`）。每 5 秒重新读一次当前会话的开关状态，点一下会提示当前状态；新对话页点一下只提示 `发送一条消息后会自动开启持续模式，无需切换`（1.0.4 起，与胶囊一致）。
- **新对话页（1.0.3 起）**：还没发第一条消息、没有 `sessionId` 的草稿态，状态条显示 `新对话将默认持续模式`（英文界面 `New chats default on`）——因为发送第一条消息后本插件会自动开启持续模式。
- **胶囊**（输入框上方）：`切换持续模式`（英文界面显示 `Persistent`）。有会话时点一下切换当前会话的开 / 关，切完给一行提示；新对话页点一下只提示 `发送一条消息后会自动开启持续模式，无需切换`，不再要求先打开一个对话。
- **顶栏按钮（1.0.5 起）**：聊天页顶栏的「持续模式」按钮（图标是循环箭头）。生成中它在，所以随时点一下就知道当前会话是不是持续模式：有会话时提示 `持续模式：开` / `持续模式：关`（英文界面 `Persistent mode: on` / `Persistent mode: off`）；新对话页提示 `发送一条消息后会自动开启持续模式，无需切换`。它只报状态，不改开关。
- **会话列表徽标（1.0.5 起）**：抽屉里每个**已开启**持续模式的会话前面会多一个 `持续模式` 徽标（英文界面 `Persist`，绿色，循环箭头图标）；没开的会话不显示徽标。每 5 秒重新读一次，所以刚开启 / 刚关闭的会话最多 5 秒后跟上。
- **生成中看不到状态条 / 胶囊是 App 的行为**：App 生成回复时会收起输入框上方那块区域（`composer.strip` 和 `composer.actions`）。所以 1.0.5 起用顶栏按钮和会话列表徽标来补上「对话进行中也能知道当前是不是持续模式」。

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
- **启动自愈的条件很窄**：只删「裸 UUID 且没有用户自己的状态」的条目；`session-` 根会话、复核会话、带 `goalId` / `teamRestore` / `effortRestore` 的记录一律保留。万一你的根会话本身就是裸 UUID 且只被「打开」过（还没有目标），它可能被当成子代理记录清掉——下次新建会话时本插件照常自动开启，影响只是少接管一次。
- **清理只在启动时做一次**：宿主加载本插件、拿到 dsh-continuous-mode 服务之后执行一次，成功即封闭。如果这次启动时服务迟迟没出现（最多等约 30 秒，并在新会话创建时兜一次底），这次就不清理，等下次重启。
- **依赖对方内部字段**：清理读的是 `dsh-continuous-mode` 1.14.0 的 `records`（Map）、`suppressed`（Set）、`lastStops`（Map）与 `persist()`。对方改了结构就什么都不删（安静跳过），不报错、不写坏文件。
- **绝不覆盖还没读入的状态**：清理前先等 `service.ready`（`loadState()` 完成）；三个容器全空（说明 `state.json` 还没读进来）就不写盘；没有可删条目也不写盘。
- **依赖版本契约**：自动开启读取的是 `dsh-continuous-mode` 的进程内注册表 `globalThis[Symbol.for('dsh.continuous-mode.ownership.v1')]`（1.14.0 起提供）。对方以后改掉这段契约，本插件会安静地失效——此时状态条显示「持续模式 未安装」。
- **需要独立复核可用**：`dsh-continuous-mode` 在原生独立 reviewer 不可用时会拒绝开启（`supportsBlindReview()` 失败即抛错）。这种情况下本插件只记一条警告，不会开启，也不会连累新会话建立。
- **会话必须还活着**：自动开启发生在 `agent/created`，理论上 Agent 已活跃；若此时 `setEnabled` 报「session is not active」，同样只记警告。
- **状态条有轮询延迟**：每 5 秒重新读一次。在 Web 界面里手动关掉后，dsh-go 的状态条最多 5 秒后才更新。
- **新对话页只显示默认行为**：草稿态没有 `sessionId`，状态条只能说明「新对话将默认持续模式」，读不到、也改不了任何会话的开关；第一条消息建立会话后，状态条恢复显示该会话的实际开 / 关。
- **顶栏按钮与会话徽标要较新的 dsh-go App**：`chat.header.actions` 和 `drawer.sessionBadge` 是较新 App 才认的原生插槽；老 App 忽略它们，状态条和胶囊照常。徽标每 5 秒重新读一次 `dsh-continuous-mode` 的 `records`，只给「已开启」的会话打标（没开的不显示）；最多列 128 条，超出时保留最近开启的会话，整张表还受桥的 16 KiB 上限约束。
- **界面只在 dsh-go 里**：Web / 桌面端只有自动开启，没有额外按钮（用持续模式自己的入口即可）。

## 许可 / License

[MIT](./LICENSE) © 2026 Mr-cjf
