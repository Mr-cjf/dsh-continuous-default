// dsh-continuous-default —— 让每个新会话默认开启 dsh-continuous-mode 的持续质量模式。
//
// 自动开启：监听宿主的 agent/created 事件，只在 source === 'startup'（全新会话）时，
// 通过 dsh-continuous-mode 公开的进程内注册表
// （globalThis[Symbol.for('dsh.continuous-mode.ownership.v1')]，一个 Set<ContinuousModeService>）
// 找到正在运行的服务，再调用 setEnabled(sessionId, true)。
// 子代理 / 委派会话（session.header.origin === 'subagent'、delegationDepth > 0，
// 或 options.subagentDepth > 0）一律跳过：持续模式只属于用户直接开的根会话。
// resume / clear / compact 一律不碰：避免把用户在旧会话里手动关掉的开关又打开。
//
// dsh-go 原生界面：输入框上方的状态条显示当前会话的开 / 关，另一个胶囊手动切换。
// 新对话页（草稿态）还没有 sessionId：状态条只说明「新对话将默认持续模式」，
// 点状态条或胶囊都只说明发送消息后会自动开启，不再要求先打开一个对话。
// 1.0.5 起再加两个「对话进行中也看得见」的原生位置：聊天页顶栏按钮
// （chat.header.actions，点一下报当前会话的开 / 关）和会话列表徽标
// （drawer.sessionBadge，在抽屉里给已开启持续模式的会话打标记）。
// 没有安装 dsh-continuous-mode、服务还没起来或已停用时，这里全部安全空转（no-op）。
//
// 启动自愈：v1.0.1 之前本插件把子代理 / 委派会话也自动开成了持续模式，这些会话的
// id 是裸 UUID，它们的记录还留在 dsh-continuous-mode 的 state.json 里（运行中手改
// 会被对方下一次持久化覆盖）。所以宿主加载本插件时清一次：只删「裸 UUID 且记录里
// 没有任何用户自己的状态」的条目，然后让 dsh-continuous-mode 用 persist() 把结果
// 写回磁盘。session- 前缀的根会话、quality-review… 复核会话和带 goalId /
// teamRestore / effortRestore 的记录一律保留。

/** dsh-continuous-mode 公开的进程内服务注册表：Set<ContinuousModeService>。 */
const OWNERSHIP = Symbol.for('dsh.continuous-mode.ownership.v1')
/** agent/created 的 source 里只有全新会话才自动开启。 */
const NEW_SESSION_SOURCE = 'startup'
/** 记住已处理过的会话，防止同一个会话重复触发自动开启。 */
const HANDLED_LIMIT = 500
/** 状态条重新读取开关状态的间隔（毫秒）。 */
const STRIP_REFRESH_MS = 5000
/** 会话列表徽标重新读取开启状态的间隔（毫秒）。 */
const BADGE_REFRESH_MS = 5000
/**
 * 会话列表徽标是一个 host 级 feed：整张 { sessionId: 徽标 } 表一起发，桥的上限是
 * 16 KiB（sessionBadgeBytes）。按 UTF-8 字节自己留出余量，装不下就少放几个，
 * 绝不把整张表顶成「invalid data」。
 */
const BADGE_FEED_BUDGET = 14000
/** 桥的 host 级徽标表最多保留 128 条（超出只留最后几条）；自己先卡住，顺序才可预期。 */
const BADGE_ENTRY_LIMIT = 128
/** 切换按钮的等待上限（毫秒）：setEnabled 要落盘，可能还要恢复 Team。 */
const TOGGLE_TIMEOUT_MS = 20000
/**
 * 被误开的历史子代理会话 id 是裸 UUID（本机根会话是 session-<uuid>，
 * 复核会话是 quality-review-…，都不匹配）。
 */
const UUID_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** 启动清理的兜底重试：dsh-continuous-mode 可能比本插件更晚装载。 */
const CLEANUP_RETRY_MS = 1500
const CLEANUP_RETRY_LIMIT = 20
const LOG_PREFIX = '[dsh-continuous-default]'

/** UTF-8 字节数：给桥的 feed 字节上限做预算，不依赖 Node 的 Buffer。 */
const UTF8 = typeof TextEncoder === 'function' ? new TextEncoder() : undefined
function utf8Bytes(text) {
  const value = String(text ?? '')
  return UTF8 === undefined ? value.length : UTF8.encode(value).length
}

export const name = 'dsh-continuous-default'

/** 空 locale 按中文处理；只有明确是英文时才用英文文案。 */
function isChinese(locale) {
  const value = String(locale ?? '').toLowerCase()
  return value === '' || !value.startsWith('en')
}

/** agent.id 就是宿主共享的 agent / 会话 id（dsh-agent：agents.get(id) 按 SessionId 查）。 */
function agentIdOf(agent) {
  const id = agent?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

/**
 * 子代理 / 委派会话判定。口径与 dsh-continuous-mode 的 isDelegatedAgent 一致
 * （session.header.origin === 'subagent' 或 delegationDepth > 0），再补上运行时
 * AgentOptions.subagentDepth。字段缺失、类型不对或读取抛错都当作根会话，
 * 宁可多开一个根会话，也不把用户的新会话误判成子代理而漏开。
 * 注意：判断只认 session header / options，不猜 id 前缀——根会话也可能是裸 UUID。
 */
function isDelegatedAgent(agent) {
  try {
    const header = agent?.session?.header
    if (header) {
      if (header.origin === 'subagent') return true
      const headerDepth = header.delegationDepth
      if (typeof headerDepth === 'number' && Number.isFinite(headerDepth) && headerDepth > 0) return true
    }
    const subagentDepth = agent?.options?.subagentDepth
    if (typeof subagentDepth === 'number' && Number.isFinite(subagentDepth) && subagentDepth > 0) return true
  } catch {}
  return false
}

function scopeSessionId(scope) {
  const id = scope?.sessionId
  return typeof id === 'string' && id !== '' ? id : undefined
}

function errorText(error) {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

/** 按码点截断，留给 toast 的长度上限。 */
function clip(text, max) {
  const chars = [...String(text ?? '')]
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
}

function warn(ctx, detail) {
  try {
    ctx.logger?.warn?.(`${LOG_PREFIX} ${detail}`)
  } catch {}
}

/** 一条普通日志：清理成功用 info，拿不到 info 就退回 log / debug，都没有就不记。 */
function note(ctx, detail) {
  try {
    const logger = ctx.logger
    const text = `${LOG_PREFIX} ${detail}`
    if (typeof logger?.info === 'function') logger.info(text)
    else if (typeof logger?.log === 'function') logger.log(text)
    else if (typeof logger?.debug === 'function') logger.debug(text)
  } catch {}
}

/** sessionId 是不是裸 UUID 形态。 */
function isUuidSessionId(sessionId) {
  return typeof sessionId === 'string' && UUID_SESSION_ID.test(sessionId)
}

/**
 * 记录里是否带着用户自己的持续模式状态：原生目标、待恢复的 Team 归属、
 * 待恢复的推理强度。带其中任何一个，这条记录就不是误开的子代理，必须保留。
 */
function hasUserState(rec) {
  if (!rec || typeof rec !== 'object') return false
  if (rec.goalId !== undefined && rec.goalId !== null && rec.goalId !== '') return true
  if (rec.teamRestore !== undefined && rec.teamRestore !== null && rec.teamRestore !== false) return true
  if (rec.effortRestore !== undefined && rec.effortRestore !== null) return true
  return false
}

/**
 * 把 dsh-continuous-mode 的容器统一成「遍历 + 按键删除」的视图：
 * records / lastStops 是 Map，suppressed 是 Set，顺带兼容普通对象。
 * 结构不认识（既不是 Map / Set 也不是对象）就返回 undefined，调用方按「不清理」处理。
 */
function bucket(collection) {
  if (collection instanceof Map) {
    return {
      size: () => collection.size,
      entries: () => [...collection.entries()],
      remove: (id) => collection.delete(id),
    }
  }
  if (collection instanceof Set) {
    return {
      size: () => collection.size,
      entries: () => [...collection].map((id) => [id, undefined]),
      remove: (id) => collection.delete(id),
    }
  }
  if (collection && typeof collection === 'object') {
    return {
      size: () => Object.keys(collection).length,
      entries: () => Object.keys(collection).map((id) => [id, collection[id]]),
      remove: (id) => delete collection[id],
    }
  }
  return undefined
}

function bucketSize(collection) {
  return bucket(collection)?.size() ?? 0
}

/**
 * 清掉历史遗留的、被误开的子代理记录：id 是裸 UUID 且（对 records 而言）记录里
 * 没有用户自己的状态。只删这一类；session- 根会话、quality-review 复核会话和带
 * goalId / teamRestore / effortRestore 的记录全部原样保留。
 * suppressed / lastStops 只存 sessionId，按 UUID 形态判定，但会避开被保护的那些 id。
 */
function sweepLegacySubagents(service) {
  const removed = { records: 0, suppressed: 0, lastStops: 0 }
  const protectedIds = new Set()
  const records = bucket(service.records)
  for (const [sessionId, rec] of records?.entries() ?? []) {
    if (isUuidSessionId(sessionId) && hasUserState(rec)) protectedIds.add(sessionId)
  }
  const sweep = (collection, key) => {
    const view = bucket(collection)
    if (view === undefined) return
    for (const [sessionId, value] of view.entries()) {
      if (!isUuidSessionId(sessionId) || protectedIds.has(sessionId)) continue
      if (key === 'records' && hasUserState(value)) continue
      if (view.remove(sessionId)) removed[key] += 1
    }
  }
  sweep(service.records, 'records')
  sweep(service.suppressed, 'suppressed')
  sweep(service.lastStops, 'lastStops')
  return removed
}

/**
 * 一次性自愈：清掉 state.json 里遗留的被误开子代理记录，并让
 * dsh-continuous-mode 自己把结果写回磁盘。
 * 返回 { status }：done = 清理完成或确认无需清理；retry = 状态还没读进来，稍后再试；
 * unavailable = 服务不可用；failed = 出错（错误信息已经记进日志，不会往上抛）。
 */
async function cleanupLegacySubagentRecords(ctx, service) {
  try {
    if (!service || service.disposed === true) return { status: 'unavailable' }
    // 关键：服务可能还在 loadState()。没读完就清理，会把空记录当成"无需清理"，
    // 更糟的是把空状态写回磁盘、覆盖掉用户所有会话记录。
    const ready = service.ready
    if (ready && typeof ready.then === 'function') await ready
    if (service.disposed === true) return { status: 'unavailable' }
    const total = bucketSize(service.records) + bucketSize(service.suppressed) + bucketSize(service.lastStops)
    // 三个容器都空：state.json 还没读进来（或者本来就是空的）。不写盘，留给下一轮重试。
    if (total === 0) return { status: 'retry' }
    const removed = sweepLegacySubagents(service)
    const count = removed.records + removed.suppressed + removed.lastStops
    if (count === 0) return { status: 'done', removed, count }
    // 走对方自己的持久化入口：persist() 串行在 writeChain 上，整体重建 state.json
    // 再原子替换，绝不会和对方自己的写盘互相踩。writeNow 只在没有 persist 时兜底。
    if (typeof service.persist === 'function') await service.persist()
    else if (typeof service.writeNow === 'function') await service.writeNow()
    note(
      ctx,
      `cleaned ${count} legacy delegated record(s): records=${removed.records}, `
      + `suppressed=${removed.suppressed}, lastStops=${removed.lastStops}`,
    )
    return { status: 'done', removed, count }
  } catch (error) {
    warn(ctx, `legacy subagent cleanup failed: ${errorText(error)}`)
    return { status: 'failed' }
  }
}

/**
 * 启动时跑一次历史遗留清理。dsh-continuous-mode 可能比本插件更晚装载，所以拿到
 * 服务之前每隔 CLEANUP_RETRY_MS 重试，最多 CLEANUP_RETRY_LIMIT 次；新会话创建时
 * 再兜一次底。清理成功收拾干净后就固定下来（settled），之后不再动手——只清一次。
 */
function scheduleLegacyCleanup(ctx) {
  let settled = false
  let running = false
  let attempts = 0
  let timer

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  const retryLater = () => {
    if (settled) return
    if (attempts >= CLEANUP_RETRY_LIMIT) {
      settled = true
      clearTimer()
      return
    }
    clearTimer()
    timer = setTimeout(run, CLEANUP_RETRY_MS)
    timer.unref?.()
  }
  const run = () => {
    if (settled || running) return
    attempts += 1
    const service = currentService()
    if (service === undefined) {
      retryLater()
      return
    }
    running = true
    void cleanupLegacySubagentRecords(ctx, service).then((result) => {
      running = false
      if (settled) return
      if (result?.status === 'done') {
        settled = true
        clearTimer()
        return
      }
      retryLater()
    })
  }
  run()
  // 新会话创建时再兜一次底：那时服务肯定已经在跑了。
  try {
    ctx.on('agent/created', () => {
      if (!settled) run()
    })
  } catch (error) {
    warn(ctx, `could not listen to agent/created for legacy cleanup: ${errorText(error)}`)
  }
}

/** 注册表里当前可用、且提供 setEnabled / status 的服务实例。 */
function activeServices() {
  const registry = globalThis[OWNERSHIP]
  if (!(registry instanceof Set)) return []
  const list = []
  for (const service of registry) {
    if (
      service
      && service.disposed !== true
      && typeof service.setEnabled === 'function'
      && typeof service.status === 'function'
    ) {
      list.push(service)
    }
  }
  return list
}

/** 最新注册的那个服务；没有 dsh-continuous-mode 时返回 undefined。 */
function currentService() {
  const list = activeServices()
  return list.length === 0 ? undefined : list[list.length - 1]
}

/**
 * 自动开启：只对新会话生效（agent/created，source === 'startup'）。
 * 回调是 serial 派发的，所以这里绝不 await setEnabled。
 */
function subscribeAutoEnable(ctx, handled) {
  const enable = (sessionId) => {
    const service = currentService()
    if (service === undefined) return
    try {
      // 已经开着就别再触发一次 reconcile。
      if (typeof service.ownsSession === 'function' && service.ownsSession(sessionId)) return
    } catch {}
    let pending
    try {
      pending = service.setEnabled(sessionId, true)
    } catch (error) {
      warn(ctx, `could not enable continuous mode for ${sessionId}: ${errorText(error)}`)
      return
    }
    // 不 await：等待会卡住新会话的建立。
    void Promise.resolve(pending).catch((error) => {
      warn(ctx, `could not enable continuous mode for ${sessionId}: ${errorText(error)}`)
    })
  }
  const onCreated = (payload) => {
    try {
      if (payload?.source !== NEW_SESSION_SOURCE) return
      const agent = payload?.agent
      // 子代理 / 委派会话不自动开持续模式：那些不是用户直接开的对话。
      if (isDelegatedAgent(agent)) return
      const sessionId = agentIdOf(agent)
      if (sessionId === undefined || handled.has(sessionId)) return
      // 服务此刻不可用（没装 dsh-continuous-mode）时什么都不做、也不占位。
      if (currentService() === undefined) return
      handled.add(sessionId)
      while (handled.size > HANDLED_LIMIT) {
        const oldest = handled.values().next().value
        if (oldest === undefined) break
        handled.delete(oldest)
      }
      enable(sessionId)
    } catch (error) {
      warn(ctx, `agent/created listener failed: ${errorText(error)}`)
    }
  }
  try {
    ctx.on('agent/created', onCreated)
  } catch (error) {
    warn(ctx, `could not listen to agent/created: ${errorText(error)}`)
  }
}

/** dsh-go 手机原生界面：状态条 + 手动开 / 关胶囊 + 顶栏按钮 + 会话列表徽标。 */
function mountDshGo(ctx) {
  // 胶囊：点一下切换当前会话的持续模式。
  ctx.dshGo.on('toggle', (scope, event) => {
    const zh = isChinese(event?.locale)
    const sessionId = scopeSessionId(scope)
    const service = currentService()
    if (service === undefined) {
      return { toast: zh ? '还没有安装持续模式插件' : 'Continuous mode is not installed' }
    }
    // 新对话页（草稿态）没有 sessionId：第一条消息建立会话时会自动开启，不需要切换。
    if (sessionId === undefined) {
      return {
        toast: zh
          ? '发送一条消息后会自动开启持续模式，无需切换'
          : 'Continuous mode turns on once you send',
      }
    }
    return {
      pending: {
        label: zh ? '正在切换持续模式' : 'Switching mode',
        timeoutMs: TOGGLE_TIMEOUT_MS,
      },
      result: async (signal) => {
        if (signal?.aborted) return { toast: zh ? '已取消' : 'Cancelled' }
        try {
          const state = await service.status(sessionId)
          const wasEnabled = state?.enabled === true
          await service.setEnabled(sessionId, !wasEnabled)
          return {
            toast: wasEnabled
              ? (zh ? '持续模式已关闭' : 'Persistent mode is off')
              : (zh ? '持续模式已开启' : 'Persistent mode is on'),
          }
        } catch (error) {
          return {
            toast: zh
              ? `切换失败：${clip(errorText(error), 30)}`
              : `Could not switch: ${clip(errorText(error), 20)}`,
          }
        }
      },
    }
  })

  // 状态条点按：只报当前状态，不改动开关；新对话页只说明发送消息后会自动开启。
  ctx.dshGo.on('status', async (scope, event) => {
    const zh = isChinese(event?.locale)
    const sessionId = scopeSessionId(scope)
    const service = currentService()
    if (service === undefined) {
      return { toast: zh ? '还没有安装持续模式插件' : 'Continuous mode is not installed' }
    }
    // 新对话页（草稿态）没有 sessionId：第一条消息建立会话时会自动开启，无需切换。
    if (sessionId === undefined) {
      return {
        toast: zh
          ? '发送一条消息后会自动开启持续模式，无需切换'
          : 'Continuous mode turns on once you send',
      }
    }
    try {
      const state = await service.status(sessionId)
      return {
        toast: state?.enabled === true
          ? (zh ? '持续模式开着' : 'Persistent mode is on')
          : (zh ? '持续模式关着' : 'Persistent mode is off'),
      }
    } catch {
      return { toast: zh ? '读不到持续模式状态' : 'Could not read the state' }
    }
  })

  // 聊天页顶栏按钮（chat.header.actions）：生成中也在，点一下报当前会话的开 / 关。
  ctx.dshGo.on('header-status', async (scope, event) => {
    const zh = isChinese(event?.locale)
    const sessionId = scopeSessionId(scope)
    const service = currentService()
    if (service === undefined) {
      return { toast: zh ? '还没有安装持续模式插件' : 'Continuous mode is not installed' }
    }
    // 新对话页（草稿态）没有 sessionId：第一条消息建立会话时自动开启，无需切换。
    if (sessionId === undefined) {
      return {
        toast: zh
          ? '发送一条消息后会自动开启持续模式，无需切换'
          : 'Continuous mode turns on once you send',
      }
    }
    try {
      const state = await service.status(sessionId)
      return {
        toast: state?.enabled === true
          ? (zh ? '持续模式：开' : 'Persistent mode: on')
          : (zh ? '持续模式：关' : 'Persistent mode: off'),
      }
    } catch {
      return { toast: zh ? '读不到持续模式状态' : 'Could not read the state' }
    }
  })

  // 状态条：推 { text, tone }，返回取消函数。
  ctx.dshGo.strip('status', (scope, emit, caps) => {
    const zh = isChinese(caps?.locale)
    const sessionId = scopeSessionId(scope)
    let stopped = false
    let last
    const push = (text, tone) => {
      if (stopped) return
      const key = `${tone ?? ''}|${text}`
      if (key === last) return
      last = key
      emit({ text, tone })
    }
    const refresh = () => {
      if (currentService() === undefined) {
        push(zh ? '持续模式 未安装' : 'Persistent missing', 'muted')
        return undefined
      }
      // 新对话页（草稿态）还没有 sessionId：还没法读写开关，只说明默认会开启。
      if (sessionId === undefined) {
        push(zh ? '新对话将默认持续模式' : 'New chats default on', 'muted')
        return undefined
      }
      return Promise.resolve()
        .then(() => currentService()?.status(sessionId))
        .then((state) => {
          if (state?.enabled === true) push(zh ? '持续模式 开' : 'Persistent on', 'good')
          else push(zh ? '持续模式 关' : 'Persistent off', 'muted')
        })
        .catch(() => push(zh ? '持续模式 异常' : 'Persistent error', 'muted'))
    }
    void refresh()
    const timer = setInterval(() => {
      void refresh()
    }, STRIP_REFRESH_MS)
    timer.unref?.()
    return () => {
      stopped = true
      clearInterval(timer)
    }
  })

  // 会话列表徽标（drawer.sessionBadge）：host 级 feed，scope 是空的——按 dsh-continuous-mode
  // 的 records 自己列一张 { sessionId: 徽标 } 表。开着的会话才出现在表里，没开的不显示徽标。
  ctx.dshGo.sessionBadge('session-badge', (_scope, emit, caps) => {
    const zh = isChinese(caps?.locale)
    let stopped = false
    let last
    const push = (badges) => {
      if (stopped) return
      const key = JSON.stringify(badges)
      if (key === last) return
      last = key
      emit(badges)
    }
    const refresh = () => {
      const badges = {}
      const service = currentService()
      const records = service === undefined ? undefined : bucket(service.records)
      let budget = BADGE_FEED_BUDGET
      let count = 0
      // 从最新开启的会话往前收：装不下（字节预算 / 条数）就停在最新的那些。
      for (const [sessionId] of (records?.entries() ?? []).reverse()) {
        if (count >= BADGE_ENTRY_LIMIT) break
        if (typeof sessionId !== 'string' || sessionId === '') continue
        const badge = {
          text: zh ? '持续模式' : 'Persist',
          tone: 'good',
          icon: 'repeat',
        }
        const cost = utf8Bytes(JSON.stringify(sessionId)) + utf8Bytes(JSON.stringify(badge)) + 2
        if (cost > budget) break
        budget -= cost
        count += 1
        badges[sessionId] = badge
      }
      push(badges)
    }
    refresh()
    const timer = setInterval(refresh, BADGE_REFRESH_MS)
    timer.unref?.()
    return () => {
      stopped = true
      clearInterval(timer)
    }
  })
}

export function apply(ctx) {
  const handled = new Set()
  subscribeAutoEnable(ctx, handled)
  scheduleLegacyCleanup(ctx)
  ctx.inject(['dshGo'], (goCtx) => {
    try {
      mountDshGo(goCtx)
    } catch (error) {
      warn(ctx, `dsh-go surfaces unavailable: ${errorText(error)}`)
    }
  })
}
