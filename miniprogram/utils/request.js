/**
 * 云函数统一调用封装
 * @param {string} name 云函数名称
 * @param {object} data 请求参数
 * @param {object} options 配置项
 * @returns {Promise<object|null>}
 */
const DEFAULT_SLOW_THRESHOLD_MS = 1500
/** 仅用于性能日志：业务已成功时超过该时长记 warn，避免控制台误报 error */
const DEFAULT_VERY_SLOW_THRESHOLD_MS = 8000
/** 云函数客户端等待上限（毫秒），与开发者工具默认过短超时导致的 timeout 有关 */
const CLOUD_CALL_TIMEOUT_MS = 60000
const REQUEST_LOG_CONFIG_KEY = 'requestLogConfig'

function buildTraceId() {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function normalizeErrorMessage(error) {
  return String(error && error.errMsg ? error.errMsg : error?.message || '')
}

function classifyError(errMsgLower) {
  if (errMsgLower.includes('timeout')) return 'timeout'
  if (errMsgLower.includes('function not found') || errMsgLower.includes('functionname')) return 'function_not_found'
  if (errMsgLower.includes('permission') || errMsgLower.includes('auth')) return 'permission'
  return 'unknown'
}

function printPerfLog(level, summary, detail) {
  const payload = `[request.call] ${summary} | ${JSON.stringify(detail)}`
  if (level === 'error') {
    console.error(payload)
    return
  }
  if (level === 'warn') {
    console.warn(payload)
    return
  }
  console.info(payload)
}

function getRuntimeLogConfig() {
  const cfg = wx.getStorageSync(REQUEST_LOG_CONFIG_KEY) || {}
  return {
    enabled: cfg.enabled !== false,
    slowThresholdMs: Number(cfg.slowThresholdMs || DEFAULT_SLOW_THRESHOLD_MS),
    verySlowThresholdMs: Number(cfg.verySlowThresholdMs || DEFAULT_VERY_SLOW_THRESHOLD_MS)
  }
}

function setRequestLogConfig(config = {}) {
  const current = getRuntimeLogConfig()
  const next = {
    enabled: config.enabled === undefined ? current.enabled : config.enabled !== false,
    slowThresholdMs: Math.max(0, Number(config.slowThresholdMs || current.slowThresholdMs)),
    verySlowThresholdMs: Math.max(0, Number(config.verySlowThresholdMs || current.verySlowThresholdMs))
  }
  if (next.verySlowThresholdMs < next.slowThresholdMs) {
    next.verySlowThresholdMs = next.slowThresholdMs
  }
  wx.setStorageSync(REQUEST_LOG_CONFIG_KEY, next)
  return next
}

async function call(name, data = {}, options = {}) {
  const {
    loading = false,
    loadingText = '加载中...',
    showError = true,
    retryOnTimeout = 1,
    logPerformance = true,
    slowThresholdMs = DEFAULT_SLOW_THRESHOLD_MS,
    verySlowThresholdMs = DEFAULT_VERY_SLOW_THRESHOLD_MS,
    requestTag = ''
  } = options
  const runtimeCfg = getRuntimeLogConfig()
  const finalLogEnabled = logPerformance && runtimeCfg.enabled
  if (loading) {
    wx.showLoading({ title: loadingText, mask: true })
  }

  const traceId = buildTraceId()
  const startAt = Date.now()
  const action = String(data && data.action ? data.action : '')
  const summary = `${traceId} ${name}${action ? `:${action}` : ''}${requestTag ? `#${requestTag}` : ''}`

  try {
    let attempt = 0
    const maxAttempt = Math.max(1, Number(retryOnTimeout || 0) + 1)
    const validSlowThreshold = Math.max(0, Number(slowThresholdMs || runtimeCfg.slowThresholdMs || 0))
    const validVerySlowThreshold = Math.max(validSlowThreshold, Number(verySlowThresholdMs || runtimeCfg.verySlowThresholdMs || 0))
    while (attempt < maxAttempt) {
      try {
        const res = await wx.cloud.callFunction({
          name,
          data,
          timeout: CLOUD_CALL_TIMEOUT_MS
        })
        const result = res.result || {}
        const elapsed = Date.now() - startAt
        if (finalLogEnabled) {
          let level = 'info'
          const codeOk = typeof result.code === 'number' && result.code === 0
          if (elapsed >= validVerySlowThreshold) {
            // 业务成功但耗时长：用 warn，避免与真实失败混淆（见图一控制台误报）
            level = codeOk ? 'warn' : 'error'
          } else if (elapsed >= validSlowThreshold) {
            level = 'warn'
          }
          printPerfLog(level, `${summary} success`, {
            elapsed_ms: elapsed,
            attempt: `${attempt + 1}/${maxAttempt}`,
            code: typeof result.code === 'number' ? result.code : 'invalid'
          })
        }
        if (typeof result.code !== 'number') {
          if (showError) {
            wx.showToast({ title: '服务返回格式异常', icon: 'none' })
          }
          return { code: 500, message: '返回格式错误', data: null }
        }
        if (result.code !== 0) {
          if (showError) {
            wx.showToast({ title: result.message || '请求失败', icon: 'none' })
          }
        }
        return result
      } catch (error) {
        const errMsg = normalizeErrorMessage(error)
        const errMsgLower = errMsg.toLowerCase()
        const isTimeout = errMsgLower.includes('timeout')
        attempt += 1
        if (!(isTimeout && attempt < maxAttempt)) {
          if (finalLogEnabled) {
            const elapsed = Date.now() - startAt
            printPerfLog('warn', `${summary} failed`, {
              elapsed_ms: elapsed,
              attempt: `${attempt}/${maxAttempt}`,
              reason: classifyError(errMsgLower),
              err_msg: errMsg
            })
          }
          throw error
        }
        if (finalLogEnabled) {
          const elapsed = Date.now() - startAt
          printPerfLog('warn', `${summary} timeout retry`, {
            elapsed_ms: elapsed,
            attempt: `${attempt}/${maxAttempt}`,
            reason: 'timeout'
          })
        }
      }
    }
  } catch (error) {
    const errMsg = normalizeErrorMessage(error)
    const errMsgLower = errMsg.toLowerCase()
    const isTimeout = errMsgLower.includes('timeout')
    if (isTimeout) {
      console.warn(`[request.call] timeout suppressed | ${summary}`)
    } else {
      console.error('[request.call] 调用失败', error)
    }

    if (showError) {
      const isFunctionNotFound = errMsg.includes('FunctionName') || errMsgLower.includes('function not found')
      wx.showToast({
        title: isFunctionNotFound
          ? '云函数未部署，请先上传'
          : (isTimeout ? '请求超时，请稍后重试' : '网络异常，请稍后重试'),
        icon: 'none'
      })
    }
    return null
  } finally {
    if (loading) wx.hideLoading()
  }
}

module.exports = {
  call,
  setRequestLogConfig
}
