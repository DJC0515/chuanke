const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function buildOperationLog(action, operator, note) {
  return {
    action,
    operator,
    note: note || '',
    time: new Date().toISOString()
  }
}

function isCollectionNotExistsError(error) {
  const msg = String(error?.errMsg || error?.message || '')
  return msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
}

async function ensureOrdersCollection() {
  await db.collection('orders').limit(1).get().catch((error) => {
    if (isCollectionNotExistsError(error)) {
      throw new Error('orders 集合不存在，请先在云开发控制台创建')
    }
    throw error
  })
}

const DEFAULT_ORDER_BIZ_RULES = {
  unpaidTimeoutMinutes: 30,
  pickupTimeoutHours: 24
}

function normalizePositiveInt(raw, fallback, min, max) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  const v = Math.floor(n)
  if (v < min) return fallback
  if (v > max) return max
  return v
}

function toDateOrNull(raw) {
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

async function loadOrderBizRules() {
  const cfgRes = await db.collection('system_settings').doc('order_biz_rules').get().catch(() => null)
  const cfg = cfgRes && cfgRes.data ? cfgRes.data : {}
  return {
    unpaidTimeoutMinutes: normalizePositiveInt(
      cfg.unpaidTimeoutMinutes,
      DEFAULT_ORDER_BIZ_RULES.unpaidTimeoutMinutes,
      1,
      24 * 60
    ),
    pickupTimeoutHours: normalizePositiveInt(
      cfg.pickupTimeoutHours,
      DEFAULT_ORDER_BIZ_RULES.pickupTimeoutHours,
      1,
      30 * 24
    )
  }
}

/**
 * 自动取消超时未支付订单（到店自取）。
 *
 * 说明：
 * 1) 仅处理 status=unpaid 的订单，不影响已支付订单。
 * 2) 优先按 payExpireAt 判定，兼容历史数据时回退到 createTime+timeoutMinutes。
 * 3) 当前不做分布式锁；后续接入 Redis 可在 runAll 外层加锁避免并发重复扫描。
 */
async function cancelUnpaidTimeoutOrders(timeoutMinutes, scanLimit) {
  const now = Date.now()
  const queryRes = await db.collection('orders').where({
    status: 'unpaid'
  }).limit(scanLimit).get()

  const list = queryRes.data || []
  const candidates = list.filter((row) => {
    const expireAt = toDateOrNull(row.payExpireAt)
    if (expireAt) return expireAt.getTime() <= now
    const createdAt = toDateOrNull(row.createTime)
    if (!createdAt) return false
    return createdAt.getTime() + timeoutMinutes * 60 * 1000 <= now
  })
  const cancelledIds = []

  for (const row of candidates) {
    const operationLogs = (row.operationLogs || []).concat([
      buildOperationLog('timeout_cancel', 'system', `超时${timeoutMinutes}分钟未支付，系统自动取消`)
    ])
    await db.collection('orders').doc(row._id).update({
      data: {
        status: 'cancelled',
        cancelReason: `超时${timeoutMinutes}分钟未支付，系统自动取消`,
        cancelTime: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    cancelledIds.push(String(row._id || ''))
  }

  return {
    timeoutMinutes,
    scanned: list.length,
    matched: candidates.length,
    cancelledCount: cancelledIds.length,
    cancelledIds
  }
}

/**
 * 标记超时未自提订单（不直接改为 cancelled，避免未经退款先关单）。
 *
 * 背景：现阶段退款必须走微信退款链路，自动关单前需先确保退款受理。
 * 因此本任务先做「超时标记」，为客服/商户介入和后续自动退款编排提供依据。
 * 判定优先使用 pickupDeadlineAt，缺失时回退 pickupReadyTime+timeoutHours。
 */
async function markPendingPickupOverdue(timeoutHours, scanLimit) {
  const now = Date.now()
  const queryRes = await db.collection('orders').where({
    status: 'pending_pickup',
    pickupOverdue: _.neq(true)
  }).limit(scanLimit).get()

  const list = queryRes.data || []
  const candidates = list.filter((row) => {
    const deadlineAt = toDateOrNull(row.pickupDeadlineAt)
    if (deadlineAt) return deadlineAt.getTime() <= now
    const readyAt = toDateOrNull(row.pickupReadyTime)
    if (readyAt) return readyAt.getTime() + timeoutHours * 60 * 60 * 1000 <= now
    return false
  })
  const markedIds = []

  for (const row of candidates) {
    const operationLogs = (row.operationLogs || []).concat([
      buildOperationLog('pickup_overdue_mark', 'system', `待自提超过${timeoutHours}小时，系统自动标记超时`)
    ])
    await db.collection('orders').doc(row._id).update({
      data: {
        pickupOverdue: true,
        pickupOverdueAt: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    markedIds.push(String(row._id || ''))
  }

  return {
    timeoutHours,
    scanned: list.length,
    matched: candidates.length,
    markedCount: markedIds.length,
    markedIds
  }
}

async function requestOrderSystemAutoRefund(orderId, reason) {
  const data = {
    action: 'systemRefundOverduePickup',
    orderId: String(orderId || '').trim(),
    reason: String(reason || '待自提超时自动退款').trim() || '待自提超时自动退款',
    _fromOrderTimeoutFunction: true
  }
  const dispatchToken = String(process.env.ORDER_TIMEOUT_DISPATCH_TOKEN || '').trim()
  if (dispatchToken) data._dispatchToken = dispatchToken
  const callRes = await cloud.callFunction({
    name: 'order',
    data
  }).catch((error) => ({
    err: error,
    result: null
  }))
  if (callRes && callRes.err) {
    const msg = String(callRes.err && (callRes.err.errMsg || callRes.err.message) ? (callRes.err.errMsg || callRes.err.message) : '调用 order.systemRefundOverduePickup 失败')
    return { ok: false, code: 500, message: msg, data: null }
  }
  const result = callRes && callRes.result ? callRes.result : null
  if (!result || Number(result.code) !== 0) {
    return {
      ok: false,
      code: Number(result && result.code ? result.code : 500),
      message: String(result && result.message ? result.message : '自动退款失败'),
      data: result && result.data ? result.data : null
    }
  }
  return { ok: true, code: 0, message: 'success', data: result.data || null }
}

/**
 * 待自提超时自动退款编排（第一版）
 * - 默认 dryRun=true，仅返回候选列表，不触发退款
 * - 真实执行时逐单调用 order.systemRefundOverduePickup
 */
async function autoRefundOverduePickup(timeoutHours, scanLimit, dryRun) {
  const now = Date.now()
  const queryRes = await db.collection('orders').where({
    status: 'pending_pickup',
    paymentStatus: 'paid',
    paymentMethod: 'wechat'
  }).limit(scanLimit).get()
  const list = queryRes.data || []
  const candidates = list.filter((row) => {
    const deadlineAt = toDateOrNull(row.pickupDeadlineAt)
    if (deadlineAt) return deadlineAt.getTime() <= now
    const readyAt = toDateOrNull(row.pickupReadyTime)
    if (readyAt) return readyAt.getTime() + timeoutHours * 60 * 60 * 1000 <= now
    return !!row.pickupOverdue
  })

  if (dryRun) {
    return {
      timeoutHours,
      dryRun: true,
      scanned: list.length,
      matched: candidates.length,
      requestedCount: 0,
      successCount: 0,
      failedCount: 0,
      candidates: candidates.map((row) => ({
        orderId: String(row._id || ''),
        orderNo: String(row.orderNo || ''),
        pickupDeadlineAt: row.pickupDeadlineAt || null,
        pickupReadyTime: row.pickupReadyTime || null,
        pickupOverdue: !!row.pickupOverdue
      })),
      failures: []
    }
  }

  const successIds = []
  const failures = []
  for (const row of candidates) {
    const orderId = String(row._id || '')
    if (!orderId) continue
    const reason = `待自提超过${timeoutHours}小时，系统自动退款`
    const result = await requestOrderSystemAutoRefund(orderId, reason)
    if (result.ok) {
      successIds.push(orderId)
    } else {
      failures.push({
        orderId,
        orderNo: String(row.orderNo || ''),
        code: result.code,
        message: String(result.message || '自动退款失败')
      })
    }
  }

  return {
    timeoutHours,
    dryRun: false,
    scanned: list.length,
    matched: candidates.length,
    requestedCount: candidates.length,
    successCount: successIds.length,
    failedCount: failures.length,
    successIds,
    failures
  }
}

exports.main = async (event) => {
  const action = String(event?.action || 'runAll')
  const scanLimit = Math.max(1, Math.min(200, Number(event?.limit || 100)))

  try {
    await ensureOrdersCollection()
    const rules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
    const timeoutMinutes = normalizePositiveInt(
      event?.timeoutMinutes,
      rules.unpaidTimeoutMinutes,
      1,
      24 * 60
    )
    const pickupTimeoutHours = normalizePositiveInt(
      event?.pickupTimeoutHours,
      rules.pickupTimeoutHours,
      1,
      30 * 24
    )

    if (action === 'cancelUnpaid') {
      const result = await cancelUnpaidTimeoutOrders(timeoutMinutes, scanLimit)
      return success({ action, rules, ...result })
    }

    if (action === 'markPendingPickupOverdue') {
      const result = await markPendingPickupOverdue(pickupTimeoutHours, scanLimit)
      return success({ action, rules, ...result })
    }

    if (action === 'autoRefundOverduePickup') {
      const dryRun = event?.dryRun !== false
      const result = await autoRefundOverduePickup(pickupTimeoutHours, scanLimit, dryRun)
      return success({ action, rules, ...result })
    }

    if (action === 'runAll') {
      const unpaid = await cancelUnpaidTimeoutOrders(timeoutMinutes, scanLimit)
      const pickupOverdue = await markPendingPickupOverdue(pickupTimeoutHours, scanLimit)
      const enableAutoRefund = event?.enableAutoRefund === true
      let autoRefund = null
      if (enableAutoRefund) {
        const dryRun = event?.dryRun !== false
        autoRefund = await autoRefundOverduePickup(pickupTimeoutHours, scanLimit, dryRun)
      }
      return success({ action, rules, unpaid, pickupOverdue, autoRefund })
    }

    return fail(422, '无效的 action，仅支持 runAll / cancelUnpaid / markPendingPickupOverdue / autoRefundOverduePickup')
  } catch (error) {
    console.error('[order-timeout] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}

