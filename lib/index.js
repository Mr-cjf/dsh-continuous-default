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
// 没有安装 dsh-continuous-mode、服务还没起来或已停用时，这里全部安全空转（no-op）。

/** dsh-continuous-mode 公开的进程内服务注册表：Set<ContinuousModeService>。 */
const OWNERSHIP = Symbol.for('dsh.continuous-mode.ownership.v1')
/** agent/created 的 source 里只有全新会话才自动开启。 */
const NEW_SESSION_SOURCE = 'startup'
/** 记住已处理过的会话，防止同一个会话重复触发自动开启。 */
const HANDLED_LIMIT = 500
/** 状态条重新读取开关状态的间隔（毫秒）。 */
const STRIP_REFRESH_MS = 5000
/** 切换按钮的等待上限（毫秒）：setEnabled 要落盘，可能还要恢复 Team。 */
const TOGGLE_TIMEOUT_MS = 20000
const LOG_PREFIX = '[dsh-continuous-default]'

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

/** dsh-go 手机原生界面：状态条 + 手动开 / 关胶囊。 */
function mountDshGo(ctx) {
  // 胶囊：点一下切换当前会话的持续模式。
  ctx.dshGo.on('toggle', (scope, event) => {
    const zh = isChinese(event?.locale)
    const sessionId = scopeSessionId(scope)
    const service = currentService()
    if (service === undefined) {
      return { toast: zh ? '还没有安装持续模式插件' : 'Continuous mode is not installed' }
    }
    if (sessionId === undefined) {
      return { toast: zh ? '请先打开一个对话' : 'Open a conversation first' }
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

  // 状态条点按：只报当前状态，不改动开关。
  ctx.dshGo.on('status', async (scope, event) => {
    const zh = isChinese(event?.locale)
    const sessionId = scopeSessionId(scope)
    const service = currentService()
    if (service === undefined) {
      return { toast: zh ? '还没有安装持续模式插件' : 'Continuous mode is not installed' }
    }
    if (sessionId === undefined) {
      return { toast: zh ? '请先打开一个对话' : 'Open a conversation first' }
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
      if (sessionId === undefined) return undefined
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
}

export function apply(ctx) {
  const handled = new Set()
  subscribeAutoEnable(ctx, handled)
  ctx.inject(['dshGo'], (goCtx) => {
    try {
      mountDshGo(goCtx)
    } catch (error) {
      warn(ctx, `dsh-go surfaces unavailable: ${errorText(error)}`)
    }
  })
}
