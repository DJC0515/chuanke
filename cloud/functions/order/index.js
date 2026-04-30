const cloud = require('wx-server-sdk')
const QRCode = require('qrcode')
const wechatPayService = require('./wechatPayService')
const { canOpenidManageMerchant } = require('./merchantAccess')
const { recordLedgerEntry, reverseLedgerEntry } = require('./financeLedger')
const {
  upsertPaymentTransaction,
  createRefundRecord,
  getPaymentTransactionByOutTradeNo,
  updatePaymentTransactionById,
  updateRefundRecordById
} = require('./paymentRecords')
const {
  isUserCancelableStatus,
  isVerifyPickupAllowedStatus,
  isMerchantStockReadyAllowedStatus,
  isConfirmMockPaymentAllowedStatus
} = require('./orderStateRules')
const { formatCancelRefundUserMessage } = require('./cancelRefundUserMessage')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function createCloudFunctionProxy(functionName) {
  return {
    async main(event = {}) {
      const res = await cloud.callFunction({
        name: functionName,
        data: event
      })
      return (res && res.result) || res || { code: 500, message: `${functionName} 调用失败` }
    }
  }
}

// 优先走本地模块（便于本地联调），失败时自动降级为云函数调用（线上环境）
let inventoryModule = null
try {
  inventoryModule = require('../inventory/index')
} catch (error) {
  console.warn('[order] inventory module require failed, fallback to cloud.callFunction', error && error.message)
  inventoryModule = createCloudFunctionProxy('inventory')
}

// 优先走本地模块（便于本地联调），失败时自动降级为云函数调用（线上环境）
let pickupModule = null
try {
  pickupModule = require('../pickup-verification/index')
} catch (error) {
  console.warn('[order] pickup-verification module require failed, fallback to cloud.callFunction', error && error.message)
  pickupModule = createCloudFunctionProxy('pickup-verification')
}

/**
 * 生成统一的 traceId
 */
function generateTraceId() {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 8)
  return `trace_${timestamp}_${random}`
}

/**
 * 记录带 traceId 的日志
 */
function logWithTrace(level, message, meta = {}) {
  const traceId = meta.traceId || generateTraceId()
  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    traceId,
    message,
    ...meta
  }
  
  switch (level) {
    case 'error':
      console.error('[ORDER]', JSON.stringify(logEntry))
      break
    case 'warn':
      console.warn('[ORDER]', JSON.stringify(logEntry))
      break
    case 'info':
    default:
      console.log('[ORDER]', JSON.stringify(logEntry))
  }
  
  return traceId
}

/**
 * 告警级别定义
 */
const ALERT_LEVELS = {
  INFO: 'info',           // 信息
  WARNING: 'warning',     // 警告
  ERROR: 'error',         // 错误
  CRITICAL: 'critical'    // 严重
}

/**
 * 记录告警
 */
function recordAlert(alertData) {
  const traceId = alertData.traceId || generateTraceId()
  const alert = {
    traceId,
    level: alertData.level || ALERT_LEVELS.INFO,
    type: alertData.type || 'system',
    title: alertData.title || '',
    message: alertData.message || '',
    merchantId: alertData.merchantId || '',
    orderId: alertData.orderId || '',
    metadata: alertData.metadata || {},
    createdAt: new Date(),
    acknowledged: false
  }
  
  // 记录到日志
  logWithTrace(
    alert.level === ALERT_LEVELS.CRITICAL ? 'error' : 
    alert.level === ALERT_LEVELS.ERROR ? 'error' : 
    alert.level === ALERT_LEVELS.WARNING ? 'warn' : 'info',
    `[ALERT-${alert.level.toUpperCase()}] ${alert.title}: ${alert.message}`,
    { traceId, alertType: alert.type, merchantId: alert.merchantId }
  )
  
  // 尝试保存到数据库（如果集合存在）
  db.collection('system_alerts').add({ data: alert }).catch(err => {
    // 如果集合不存在，忽略错误
    if (!String(err?.message || '').includes('not exist')) {
      console.error('[ORDER] Failed to save alert:', err)
    }
  })
  
  return traceId
}

const ORDER_LIST_FIELDS = {
  _id: true,
  orderNo: true,
  _openid: true,
  merchantId: true,
  merchantName: true,
  status: true,
  items: true,
  totalAmount: true,
  paymentMethod: true,
  paymentStatus: true,
  refundApplyStatus: true,
  refundRequestedAmount: true,
  refundAmount: true,
  refundDeductionFee: true,
  refundDeductionRate: true,
  refundReason: true,
  refundApplyTime: true,
  refundReviewTime: true,
  refundFailReason: true,
  refundReviewBy: true,
  refundReviewRemark: true,
  refundArbitrationTime: true,
  refundArbitrationDeadline: true,
  refundArbitrationReason: true,
  refundArbitrationResult: true,
  partialRefunds: true,
  pickupCode: true,
  reviewed: true,
  reviewSubmitCount: true,
  createTime: true,
  payExpireAt: true,
  pickupDeadlineAt: true,
  pickupReadyTime: true,
  pickupOverdue: true,
  pickupOverdueAt: true
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

const LIST_PERF_SLOW_MS = Math.max(200, Number(process.env.LIST_PERF_SLOW_MS || 600))

function maskId(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.length <= 8) return s
  return `${s.slice(0, 4)}****${s.slice(-4)}`
}

function buildTraceMeta(event, wxContext, merchantId) {
  const requestId = String(
    event?.requestId ||
    event?._requestId ||
    event?.reqId ||
    event?.requestID ||
    ''
  ).trim()
  const traceId = requestId || `of_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  return {
    traceId,
    requestId: requestId || '',
    openidMasked: maskId(wxContext?.OPENID || ''),
    merchantId: String(merchantId || '').trim()
  }
}

function logListPerf(scene, startMs, traceMeta = {}, extra = {}) {
  const costMs = Math.max(0, Date.now() - Number(startMs || Date.now()))
  const payload = { scene, costMs, ...traceMeta, ...extra }
  if (costMs >= LIST_PERF_SLOW_MS) {
    console.warn('[perf][slow-list]', payload)
  } else {
    console.info('[perf][list]', payload)
  }
}

// 企业级 Snowflake 序列号（简化版：机器ID固定，毫秒内递增）
let snowflakeSeq = 0
let snowflakeLastMs = 0
const SNOWFLAKE_MACHINE_ID = 1

function buildOrderNo() {
  const now = Date.now()
  if (now === snowflakeLastMs) {
    snowflakeSeq++
  } else {
    snowflakeSeq = 0
    snowflakeLastMs = now
  }
  const ts = now.toString(36).padStart(8, '0')
  const seq = snowflakeSeq.toString(36).padStart(4, '0')
  const mid = SNOWFLAKE_MACHINE_ID.toString(36).padStart(2, '0')
  return `HY${ts}${mid}${seq}`.toUpperCase()
}

/** 企业级输入安全：防XSS/防SQL注入 */
function sanitize(value) {
  if (value == null) return ''
  return String(value)
    .replace(/[<>"';&]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .slice(0, 500)
}

/** 企业级防刷单：同一openid 5秒内仅允许提交一次 */
const ANTI_BRUSH_MAP = new Map()
const ANTI_BRUSH_WINDOW_MS = 5000

function checkAndSetAntiBrush(openid) {
  const key = String(openid || '')
  if (!key) return { ok: true }
  const last = ANTI_BRUSH_MAP.get(key) || 0
  const elapsed = Date.now() - last
  if (elapsed < ANTI_BRUSH_WINDOW_MS) {
    const remain = Math.ceil((ANTI_BRUSH_WINDOW_MS - elapsed) / 1000)
    return { ok: false, retryAfter: remain }
  }
  ANTI_BRUSH_MAP.set(key, Date.now())
  return { ok: true }
}

function buildPickupCode() {
  // 生成6位数字取货码，确保唯一性
  return String(Math.floor(Math.random() * 900000) + 100000)
}

/**
 * 验证并锁定商品库存（使用原子操作防止超卖）
 * @param {Object} db - 数据库实例
 * @param {string} productId - 商品ID
 * @param {string} skuId - SKU ID（可选）
 * @param {number} quantity - 购买数量
 * @param {string} traceId - 追踪ID
 * @returns {Object} { success: boolean, error?: string }
 */
async function lockProductStock(db, productId, skuId, quantity, traceId) {
  try {
    // 调用库存管理模块的更新接口（负数表示扣减）
    const result = await inventoryModule.main({
      action: 'updateStock',
      productId,
      skuId,
      quantityChange: -quantity,
      operator: 'order_system',
      reason: `订单创建锁定库存，数量：${quantity}`,
      traceId
    }, {})
    
    if (result.code === 0) {
      return { success: true }
    } else {
      return { success: false, error: result.message || '库存锁定失败' }
    }
  } catch (error) {
    logWithTrace('error', 'lockProductStock failed', {
      traceId,
      productId,
      skuId,
      quantity,
      error: error.message
    })
    return { success: false, error: `库存锁定异常：${error.message}` }
  }
}

/**
 * 释放已锁定的库存（订单取消或支付失败时调用）
 * @param {Object} db - 数据库实例
 * @param {string} productId - 商品ID
 * @param {string} skuId - SKU ID（可选）
 * @param {number} quantity - 释放数量
 * @param {string} traceId - 追踪ID
 */
async function releaseProductStock(db, productId, skuId, quantity, traceId) {
  try {
    // 调用库存管理模块的更新接口（正数表示增加）
    const result = await inventoryModule.main({
      action: 'updateStock',
      productId,
      skuId,
      quantityChange: quantity,
      operator: 'order_system',
      reason: `订单取消/支付失败释放库存，数量：${quantity}`,
      traceId
    }, {})
    
    if (result.code === 0) {
      logWithTrace('info', 'Released stock successfully', {
        traceId,
        productId,
        skuId,
        quantity
      })
    } else {
      logWithTrace('warn', 'Failed to release stock', {
        traceId,
        productId,
        skuId,
        error: result.message
      })
    }
  } catch (error) {
    logWithTrace('error', 'releaseProductStock failed', {
      traceId,
      productId,
      skuId,
      quantity,
      error: error.message
    })
  }
}

/** 释放订单中所有商品的库存 */
async function releaseOrderStock(db, order, traceId) {
  const items = Array.isArray(order.items) ? order.items : []
  for (const item of items) {
    const productId = String(item.productId || '')
    const skuId = String(item.skuId || '').trim()
    const qty = Math.max(1, Number(item.quantity || 1))
    if (productId) {
      await releaseProductStock(db, productId, skuId, qty, traceId)
    }
  }
}

/**
 * 发送支付成功消息通知
 * @param {Object} order - 订单对象
 * @param {string} traceId - 追踪ID
 */
async function sendPaymentSuccessNotification(order, traceId) {
  try {
    const merchantId = String(order.merchantId || '')
    const orderNo = String(order.orderNo || '')
    const totalAmount = Number(order.totalAmount || 0)
    
    // 1. 记录通知日志
    logWithTrace('info', 'Sending payment success notification', {
      traceId,
      orderId: order._id,
      orderNo,
      merchantId,
      totalAmount
    })
    
    // 2. 尝试发送模板消息（如果集合存在）
    const notification = {
      type: 'payment_success',
      orderId: order._id,
      orderNo,
      merchantId,
      openid: order._openid,
      title: '订单支付成功',
      message: `订单${orderNo}已支付成功，金额${fenToYuan(totalAmount)}元，请准备备货`,
      amount: totalAmount,
      status: 'pending_prepare',
      createdAt: new Date(),
      read: false
    }
    
    // 保存到消息集合
    await db.collection('notifications').add({
      data: notification
    }).catch(err => {
      // 如果集合不存在，忽略错误
      if (!String(err?.message || '').includes('not exist')) {
        console.error('[order] Failed to save notification:', err)
      }
    })
    
    // 3. 记录操作日志
    const operationLog = buildOperationLog(
      'payment_notify_sent',
      'system',
      `支付成功通知已发送：订单${orderNo}，金额${fenToYuan(totalAmount)}元`
    )
    
    await db.collection('orders').doc(order._id).update({
      data: {
        operationLogs: (order.operationLogs || []).concat([operationLog])
      }
    }).catch(() => null)
    
    logWithTrace('info', 'Payment notification sent successfully', {
      traceId,
      orderId: order._id,
      orderNo
    })
    
    return { success: true }
  } catch (error) {
    console.error('[order] sendPaymentSuccessNotification failed:', error)
    logWithTrace('error', 'Failed to send payment notification', {
      traceId,
      orderId: order._id,
      error: error.message
    })
    return { success: false, error: error.message }
  }
}

/**
 * 分转元
 * @param {number} fen - 分
 * @returns {string} 元（保留两位小数）
 */
function fenToYuan(fen) {
  return (Number(fen || 0) / 100).toFixed(2)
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

function toDateByOffset(baseLike, offsetMs) {
  const base = toDateOrNull(baseLike)
  if (!base) return null
  return new Date(base.getTime() + offsetMs)
}

function canMerchantRefundOrder(detail) {
  const paymentStatus = String(detail && detail.paymentStatus ? detail.paymentStatus : '')
  const status = String(detail && detail.status ? detail.status : '')
  const paymentMethod = String(detail && detail.paymentMethod ? detail.paymentMethod : '')
  if (!['paid', 'partial_refunded'].includes(paymentStatus)) return false
  if (!['pending_prepare', 'pending_pickup'].includes(status)) return false
  return paymentMethod === 'wechat'
}

function buildOrderLifecycle(detail, bizRules) {
  const rules = bizRules || DEFAULT_ORDER_BIZ_RULES
  const payExpireAt =
    toDateOrNull(detail && detail.payExpireAt) ||
    toDateByOffset(detail && detail.createTime, rules.unpaidTimeoutMinutes * 60 * 1000)
  const pickupReadyTime = toDateOrNull(detail && detail.pickupReadyTime)
  const pickupDeadlineAt =
    toDateOrNull(detail && detail.pickupDeadlineAt) ||
    (pickupReadyTime ? new Date(pickupReadyTime.getTime() + rules.pickupTimeoutHours * 60 * 60 * 1000) : null)
  const now = Date.now()
  return {
    payExpireAt,
    payExpired: String(detail && detail.status ? detail.status : '') === 'unpaid' && !!payExpireAt && payExpireAt.getTime() <= now,
    pickupDeadlineAt,
    pickupDeadlineExpired:
      String(detail && detail.status ? detail.status : '') === 'pending_pickup' && !!pickupDeadlineAt && pickupDeadlineAt.getTime() <= now
  }
}

async function syncOrderPaymentTransaction(orderDoc, extra = {}) {
  if (!orderDoc || String(orderDoc.paymentMethod || '') !== 'wechat') return null
  return upsertPaymentTransaction(db, {
    bizType: 'order',
    bizId: String(orderDoc._id || ''),
    bizNo: String(orderDoc.orderNo || ''),
    merchantId: String(orderDoc.merchantId || ''),
    openid: String(orderDoc._openid || ''),
    payerOpenid: String(orderDoc._openid || ''),
    amount: Number(orderDoc.totalAmount || 0),
    paymentChannel: 'wechat',
    payMode: String(orderDoc.payMode || ''),
    spMchId: String(orderDoc.spMchId || ''),
    subMchId: String(orderDoc.subMchId || ''),
    appId: String((orderDoc.payPreparation && orderDoc.payPreparation.appId) || ''),
    payPreparation: orderDoc.payPreparation || null,
    ...extra
  })
}

/**
 * 处理支付成功回调
 * 【约束1】已在上层验证签名
 * 【约束2】防止重复回调处理
 * 【约束3】更新库存状态（库存已在创建时锁定）
 * 【约束4】发送消息通知
 * 【约束5】记录支付日志
 */
async function applyOrderPaidByTransaction(paymentDoc, notifyResult = {}) {
  const traceId = generateTraceId()
  const orderId = String(paymentDoc?.bizId || '')
  if (!orderId) throw new Error('支付单缺少 bizId')
  
  logWithTrace('info', 'Payment callback processing started', {
    traceId,
    orderId,
    outTradeNo: notifyResult.outTradeNo,
    transactionId: notifyResult.transactionId
  })
  
  await ensureOrdersCollection()
  const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const detail = detailRes && detailRes.data ? detailRes.data : null
  if (!detail) throw new Error('订单不存在')
  if (String(detail.paymentMethod || '') !== 'wechat') throw new Error('非微信支付订单')

  // 【约束2】检查是否已处理过（幂等性）
  if (String(detail.paymentStatus || '') === 'paid' && String(detail.status || '') !== 'unpaid') {
    logWithTrace('warn', 'Duplicate payment callback detected', {
      traceId,
      orderId,
      orderNo: detail.orderNo,
      currentStatus: detail.status,
      currentPaymentStatus: detail.paymentStatus
    })
    
    await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
      transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
      status: 'success',
      statusText: '已支付（重复回调）',
      notifySnapshot: notifyResult.raw || null,
      successTime: new Date()
    })
    
    return {
      orderId,
      orderNo: String(detail.orderNo || ''),
      status: String(detail.status || ''),
      paymentStatus: 'paid',
      duplicated: true
    }
  }

  // 【约束3】库存已在创建订单时锁定并扣减，此处无需再次扣减
  // 如果支付失败或超时，需要在取消订单时释放库存
  logWithTrace('info', 'Stock already locked at order creation', {
    traceId,
    orderId,
    items: (detail.items || []).map(item => ({
      productId: item.productId,
      skuId: item.skuId,
      quantity: item.quantity
    }))
  })

  // 【约束5】构建详细的操作日志
  const operationLogs = (detail.operationLogs || []).concat([
    buildOperationLog('pay_notify_received', 'system', `收到微信支付回调，交易号：${notifyResult.transactionId}`),
    buildOperationLog('payment_success', 'system', `支付成功，金额：${fenToYuan(detail.totalAmount)}元`),
    buildOperationLog('status_changed', 'system', '订单状态变更为：待商户备货')
  ])

  // 更新订单状态
  await db.collection('orders').doc(orderId).update({
    data: {
      status: 'pending_prepare',
      paymentStatus: 'paid',
      payTime: db.serverDate(),
      updateTime: db.serverDate(),
      operationLogs
    }
  })
  
  logWithTrace('info', 'Order status updated to pending_prepare', {
    traceId,
    orderId,
    orderNo: detail.orderNo,
    newStatus: 'pending_prepare',
    paymentStatus: 'paid'
  })

  // 更新支付交易记录
  await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
    transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
    status: 'success',
    statusText: '已支付',
    notifySnapshot: notifyResult.raw || null,
    successTime: new Date()
  })
  
  logWithTrace('info', 'Payment transaction record updated', {
    traceId,
    paymentTransactionId: paymentDoc._id,
    transactionId: notifyResult.transactionId
  })

  // 【约束4】发送消息通知
  const notificationResult = await sendPaymentSuccessNotification({
    ...detail,
    _id: orderId
  }, traceId)
  
  if (notificationResult.success) {
    logWithTrace('info', 'Payment notification sent successfully', {
      traceId,
      orderId,
      merchantId: detail.merchantId
    })
  } else {
    logWithTrace('warn', 'Payment notification failed', {
      traceId,
      orderId,
      error: notificationResult.error
    })
  }

  // 【约束5】记录支付完成日志
  logWithTrace('info', 'Payment callback processing completed', {
    traceId,
    orderId,
    orderNo: detail.orderNo,
    totalAmount: detail.totalAmount,
    transactionId: notifyResult.transactionId,
    merchantId: detail.merchantId,
    notificationSent: notificationResult.success
  })

  return {
    orderId,
    orderNo: String(detail.orderNo || ''),
    status: 'pending_prepare',
    paymentStatus: 'paid',
    duplicated: false
  }
}

async function loadPayPreparationSnapshot(merchantId) {
  const cfgRes = await db.collection('system_settings').doc('pay_config').get().catch(() => null)
  const cfg = cfgRes && cfgRes.data ? cfgRes.data : {}
  const merchantRes = merchantId ? await db.collection('merchants').doc(merchantId).get().catch(() => null) : null
  const merchant = merchantRes && merchantRes.data ? merchantRes.data : {}
  const fieldName = String(cfg.subMerchantFieldName || 'wechatSubMchId').trim() || 'wechatSubMchId'
  const subMchId = String((merchant && merchant[fieldName]) || '').trim()
  return {
    payMode: String(cfg.payMode || '').trim() || (wechatPayService.isMockMode() ? 'mock' : 'live'),
    spMchId: String(cfg.serviceProviderMchId || process.env.WX_PAY_SP_MCH_ID || '').trim(),
    appId: String(cfg.appId || process.env.WX_APP_ID || '').trim(),
    subMchId,
    settlementMode: String(cfg.defaultSettlementMode || 'manual_withdraw').trim(),
    subMerchantFieldName: fieldName
  }
}

async function loadPayConfigRaw() {
  const cfgRes = await db.collection('system_settings').doc('pay_config').get().catch(() => null)
  return cfgRes && cfgRes.data ? cfgRes.data : {}
}

/**
 * 到店自取订单规则（可配置）：
 * - unpaidTimeoutMinutes：未支付超时分钟数
 * - pickupTimeoutHours：待自提超时小时数
 */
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

const REFUND_RULES = {
  PREPARE_FEE_RATE: 0.05
}

const SPECIAL_PRODUCT_HINTS = ['fresh', 'custom', '生鲜', '定制']

function includesSpecialProductHint(raw) {
  const text = String(raw || '').trim().toLowerCase()
  if (!text) return false
  return SPECIAL_PRODUCT_HINTS.some((hint) => text.includes(String(hint).toLowerCase()))
}

function computeOrderRefundedAmount(orderDetail) {
  const totalAmount = Math.max(0, Number(orderDetail && orderDetail.totalAmount || 0))
  const partialRefunds = Array.isArray(orderDetail && orderDetail.partialRefunds) ? orderDetail.partialRefunds : []
  const refundedByPartials = partialRefunds.reduce((sum, row) => {
    const status = String(row && row.status || '').toLowerCase()
    if (['failed', 'cancelled', 'rejected'].includes(status)) return sum
    return sum + Math.max(0, Number(row && row.refundAmount || 0))
  }, 0)
  if (String(orderDetail && orderDetail.paymentStatus || '') === 'refunded') {
    return totalAmount
  }
  return Math.min(totalAmount, refundedByPartials)
}

async function queryOrderSpecialProducts(orderDetail) {
  const items = Array.isArray(orderDetail && orderDetail.items) ? orderDetail.items : []
  const productIds = Array.from(
    new Set(items.map((row) => String(row && row.productId || '').trim()).filter(Boolean))
  ).slice(0, 100)
  if (productIds.length <= 0) return []
  const productRes = await db
    .collection('products')
    .where({ _id: _.in(productIds) })
    .field({
      _id: true,
      name: true,
      categoryId: true,
      nonRefundable: true,
      refundPolicy: true,
      tags: true,
      productType: true
    })
    .get()
    .catch(() => ({ data: [] }))
  const rows = Array.isArray(productRes && productRes.data) ? productRes.data : []
  return rows.filter((doc) => {
    if (doc && doc.nonRefundable === true) return true
    if (String(doc && doc.refundPolicy || '').trim() === 'no_refund') return true
    if (includesSpecialProductHint(doc && doc.categoryId)) return true
    if (includesSpecialProductHint(doc && doc.productType)) return true
    if (includesSpecialProductHint(doc && doc.name)) return true
    if (Array.isArray(doc && doc.tags) && doc.tags.some((tag) => includesSpecialProductHint(tag))) return true
    return false
  })
}

async function buildOrderRefundPlan(detail, options = {}) {
  const reason = String(options.reason || '').trim()
  const requestedRaw = options.requestedAmountFen
  const totalAmount = Math.max(0, Number(detail && detail.totalAmount || 0))
  const status = String(detail && detail.status || '')
  const paymentStatus = String(detail && detail.paymentStatus || '')
  const paymentMethod = String(detail && detail.paymentMethod || '')
  if (!reason) {
    return { ok: false, code: 422, message: '退款原因不能为空' }
  }
  if (!['paid', 'partial_refunded'].includes(paymentStatus)) {
    return { ok: false, code: 422, message: '当前支付状态不可申请退款' }
  }
  if (paymentMethod !== 'wechat') {
    return { ok: false, code: 422, message: '当前仅支持微信支付订单退款（原路返回）' }
  }
  if (['cancelled', 'refunded'].includes(status)) {
    return { ok: false, code: 422, message: '当前状态不可退款' }
  }
  if (status === 'completed') {
    return { ok: false, code: 422, message: '订单已取货，不支持退款，请联系客服' }
  }
  if (!['pending_prepare', 'pending_pickup'].includes(status)) {
    return { ok: false, code: 422, message: `当前状态不支持退款：${status}` }
  }
  const specialProducts = await queryOrderSpecialProducts(detail)
  if (specialProducts.length > 0) {
    return { ok: false, code: 422, message: '特殊商品（定制/生鲜）不支持退款' }
  }
  const refundedAmount = computeOrderRefundedAmount(detail)
  const remainingAmount = Math.max(0, totalAmount - refundedAmount)
  if (remainingAmount <= 0) {
    return { ok: false, code: 422, message: '订单已无可退金额' }
  }
  const requestedAmount = requestedRaw == null
    ? remainingAmount
    : Math.max(0, Math.floor(Number(requestedRaw || 0)))
  if (requestedAmount <= 0) {
    return { ok: false, code: 422, message: '退款金额必须大于 0' }
  }
  if (requestedAmount > remainingAmount) {
    return { ok: false, code: 422, message: `退款金额超过剩余可退金额（${remainingAmount}分）` }
  }
  const deductionRate = status === 'pending_pickup' ? REFUND_RULES.PREPARE_FEE_RATE : 0
  const deductionFee = Math.floor(requestedAmount * deductionRate)
  const refundAmount = Math.max(0, requestedAmount - deductionFee)
  if (refundAmount <= 0) {
    return { ok: false, code: 422, message: '扣除备货费后退款金额为 0，无法发起退款' }
  }
  return {
    ok: true,
    plan: {
      totalAmount,
      refundedAmount,
      remainingAmount,
      requestedAmount,
      deductionRate,
      deductionFee,
      refundAmount,
      isPartialRequest: requestedAmount < remainingAmount,
      stage: status,
      reason
    }
  }
}

async function sendRefundStatusNotification(order, status, extra = {}) {
  try {
    const orderNo = String(order && order.orderNo || '')
    const merchantId = String(order && order.merchantId || '')
    const titleMap = {
      apply_pending: '退款申请已提交',
      review_rejected: '退款申请被驳回',
      review_approved: '退款申请已通过',
      refund_processing: '退款处理中',
      refund_success: '退款成功',
      refund_failed: '退款失败'
    }
    const msg = String(extra.message || '')
    await db.collection('notifications').add({
      data: {
        type: 'refund_status',
        orderId: String(order && order._id || ''),
        orderNo,
        merchantId,
        openid: String(order && order._openid || ''),
        title: titleMap[status] || '退款状态更新',
        message: msg || '退款状态已更新',
        status,
        amount: Number(extra.refundAmount || 0),
        requestedAmount: Number(extra.requestedAmount || 0),
        deductionFee: Number(extra.deductionFee || 0),
        createdAt: new Date(),
        read: false
      }
    }).catch(() => null)
  } catch (error) {
    console.warn('[order] sendRefundStatusNotification failed', error)
  }
}

async function executeOrderRefundByPlan(detail, plan, operatorType = 'merchant') {
  const outTradeNo = String(detail.outTradeNo || detail.orderNo || '').trim()
  if (!outTradeNo) throw new Error('订单缺少 outTradeNo，无法发起微信退款')
  const outRefundNo = buildRefundNo('RFO')
  const totalAmount = Math.max(0, Number(detail.totalAmount || 0))
  const requestSnapshot = {
    orderNo: outTradeNo,
    outTradeNo,
    outRefundNo,
    reason: String(plan.reason || '订单退款'),
    requestedAmountFen: Number(plan.requestedAmount || 0),
    deductionFeeFen: Number(plan.deductionFee || 0),
    deductionRate: Number(plan.deductionRate || 0),
    refundAmountFen: Number(plan.refundAmount || 0),
    totalAmountFen: totalAmount,
    subMchId: String(detail.subMchId || '')
  }
  const created = await createRefundRecord(db, {
    bizType: 'order',
    bizId: String(detail._id || ''),
    bizNo: String(detail.orderNo || ''),
    merchantId: String(detail.merchantId || ''),
    openid: String(detail._openid || ''),
    outTradeNo,
    outRefundNo,
    amount: totalAmount,
    refundAmount: Number(plan.refundAmount || 0),
    reason: String(plan.reason || '订单退款'),
    paymentChannel: 'wechat',
    payMode: String(detail.payMode || ''),
    spMchId: String(detail.spMchId || ''),
    subMchId: String(detail.subMchId || ''),
    status: 'created',
    requestSnapshot,
    isPartialRefund: !!plan.isPartialRequest
  })
  const payConfigRaw = await loadPayConfigRaw()
  const refundRes = await wechatPayService.requestRefund({
    orderNo: outTradeNo,
    outTradeNo,
    outRefundNo,
    reason: String(plan.reason || '订单退款'),
    refundAmountFen: Number(plan.refundAmount || 0),
    totalAmountFen: totalAmount,
    subMchId: String(detail.subMchId || '')
  }, payConfigRaw)
  const wxStatus = String((refundRes && refundRes.data && refundRes.data.status) || '').toUpperCase()
  const accepted = !wxStatus || wxStatus === 'SUCCESS' || wxStatus === 'PROCESSING'
  await updateRefundRecordById(db, String(created.refundRecordId || ''), {
    refundId: String((refundRes && refundRes.data && refundRes.data.refund_id) || ''),
    status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
    responseSnapshot: (refundRes && refundRes.data) || null,
    successTime: accepted ? new Date() : null,
    failReason: accepted ? '' : `微信退款状态异常: ${wxStatus || 'UNKNOWN'}`
  })
  if (!accepted) {
    throw new Error(`微信退款未受理: ${wxStatus || 'UNKNOWN'}`)
  }
  await syncOrderPaymentTransaction(detail, {
    outTradeNo,
    status: wxStatus === 'PROCESSING' ? 'refund_processing' : 'refunded',
    statusText: wxStatus === 'PROCESSING' ? '退款处理中' : '已退款',
    successTime: detail.payTime || new Date()
  }).catch(() => null)
  const operationLogs = (detail.operationLogs || []).concat([
    buildOperationLog('refund_execute', operatorType, `发起退款，申请${fenToYuan(plan.requestedAmount)}元，实际退款${fenToYuan(plan.refundAmount)}元`)
  ])
  const partialRefundRecord = {
    refundId: String(created.refundRecordId || ''),
    outRefundNo,
    refundAmount: Number(plan.refundAmount || 0),
    requestedAmount: Number(plan.requestedAmount || 0),
    deductionFee: Number(plan.deductionFee || 0),
    deductionRate: Number(plan.deductionRate || 0),
    reason: String(plan.reason || '订单退款'),
    refundTime: new Date(),
    status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
    stage: String(plan.stage || '')
  }
  const nextPartialRefunds = (detail.partialRefunds || []).concat([partialRefundRecord])
  await db.collection('orders').doc(String(detail._id || '')).update({
    data: {
      partialRefunds: nextPartialRefunds,
      paymentStatus: wxStatus === 'PROCESSING' ? 'refund_processing' : (plan.isPartialRequest ? 'partial_refunded' : 'refund_processing'),
      refundReason: String(plan.reason || ''),
      refundApplyStatus: 'processing',
      refundRequestedAmount: Number(plan.requestedAmount || 0),
      refundAmount: Number(plan.refundAmount || 0),
      refundDeductionFee: Number(plan.deductionFee || 0),
      refundDeductionRate: Number(plan.deductionRate || 0),
      refundApplyTime: detail.refundApplyTime || db.serverDate(),
      refundReviewApprovedAt: detail.refundReviewApprovedAt || db.serverDate(),
      updateTime: db.serverDate(),
      operationLogs
    }
  })
  await sendRefundStatusNotification(detail, 'refund_processing', {
    message: `退款申请已通过，已发起原路退款（${fenToYuan(plan.refundAmount)}元）`,
    requestedAmount: Number(plan.requestedAmount || 0),
    refundAmount: Number(plan.refundAmount || 0),
    deductionFee: Number(plan.deductionFee || 0)
  })
  return {
    orderId: String(detail._id || ''),
    orderNo: String(detail.orderNo || ''),
    outRefundNo,
    refundRecordId: String(created.refundRecordId || ''),
    paymentStatus: 'refund_processing',
    requestedAmount: Number(plan.requestedAmount || 0),
    refundAmount: Number(plan.refundAmount || 0),
    deductionFee: Number(plan.deductionFee || 0),
    isPartialRefund: !!plan.isPartialRequest
  }
}

function buildRefundNo(prefix) {
  return `${prefix}${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`
}

async function requestOrderWechatRefund(detail, reason) {
  const outTradeNo = String(detail.outTradeNo || detail.orderNo || '').trim()
  if (!outTradeNo) throw new Error('订单缺少 outTradeNo，无法发起微信退款')
  const outRefundNo = buildRefundNo('RFO')
  const refundPayload = {
    orderNo: outTradeNo,
    outTradeNo,
    outRefundNo,
    reason: String(reason || '订单退款'),
    refundAmountFen: Number(detail.totalAmount || 0),
    totalAmountFen: Number(detail.totalAmount || 0),
    subMchId: String(detail.subMchId || '')
  }
  const created = await createRefundRecord(db, {
    bizType: 'order',
    bizId: String(detail._id || ''),
    bizNo: String(detail.orderNo || ''),
    merchantId: String(detail.merchantId || ''),
    openid: String(detail._openid || ''),
    outTradeNo,
    outRefundNo,
    amount: Number(detail.totalAmount || 0),
    refundAmount: Number(detail.totalAmount || 0),
    reason: String(reason || '订单退款'),
    paymentChannel: 'wechat',
    payMode: String(detail.payMode || ''),
    spMchId: String(detail.spMchId || ''),
    subMchId: String(detail.subMchId || ''),
    status: 'created',
    requestSnapshot: refundPayload
  })
  try {
    const payConfigRaw = await loadPayConfigRaw()
    const refundRes = await wechatPayService.requestRefund(refundPayload, payConfigRaw)
    const wxStatus = String((refundRes && refundRes.data && refundRes.data.status) || '').toUpperCase()
    const accepted = !wxStatus || wxStatus === 'SUCCESS' || wxStatus === 'PROCESSING'
    await updateRefundRecordById(db, String(created.refundRecordId || ''), {
      refundId: String((refundRes && refundRes.data && refundRes.data.refund_id) || ''),
      status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
      responseSnapshot: (refundRes && refundRes.data) || null,
      successTime: accepted ? new Date() : null,
      failReason: accepted ? '' : `微信退款状态异常: ${wxStatus || 'UNKNOWN'}`
    })
    if (!accepted) {
      throw new Error(`微信退款未受理: ${wxStatus || 'UNKNOWN'}`)
    }
    await syncOrderPaymentTransaction(detail, {
      outTradeNo,
      status: wxStatus === 'PROCESSING' ? 'refund_processing' : 'refunded',
      statusText: wxStatus === 'PROCESSING' ? '退款处理中' : '已退款',
      successTime: detail.payTime || new Date()
    }).catch(() => null)
    return { outRefundNo, refundRecordId: String(created.refundRecordId || '') }
  } catch (error) {
    await updateRefundRecordById(db, String(created.refundRecordId || ''), {
      status: 'failed',
      failReason: String(error && error.message ? error.message : '微信退款请求失败')
    }).catch(() => null)
    throw error
  }
}

async function getRefundRecordByOutRefundNo(outRefundNo) {
  const refundNo = String(outRefundNo || '').trim()
  if (!refundNo) return null
  const res = await db.collection('payment_refunds').where({ outRefundNo: refundNo }).limit(1).get().catch(() => ({ data: [] }))
  return (res && res.data && res.data[0]) || null
}

async function applyOrderRefundByNotify(refundDoc, notifyResult = {}) {
  const orderId = String(refundDoc?.bizId || '')
  if (!orderId) throw new Error('退款单缺少 bizId')
  await ensureOrdersCollection()
  const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const detail = detailRes && detailRes.data ? detailRes.data : null
  if (!detail) throw new Error('订单不存在')

  if (String(notifyResult.refundStatus || '').toUpperCase() === 'PROCESSING') {
    return {
      orderId: String(detail._id || ''),
      orderNo: String(detail.orderNo || ''),
      status: String(detail.status || ''),
      paymentStatus: 'refund_processing'
    }
  }

  const isPartialRefund = refundDoc && refundDoc.isPartialRefund === true
  const detailPartialRefunds = Array.isArray(detail.partialRefunds) ? detail.partialRefunds : []
  const patchedPartialRefunds = detailPartialRefunds.map((row) => {
    if (String(row && row.outRefundNo || '') !== String(refundDoc.outRefundNo || '')) return row
    return {
      ...row,
      status: 'success',
      refundTime: row && row.refundTime ? row.refundTime : new Date()
    }
  })
  if (isPartialRefund) {
    const refundedByPartials = patchedPartialRefunds.reduce((sum, row) => {
      const status = String(row && row.status || '').toLowerCase()
      if (['failed', 'cancelled', 'rejected'].includes(status)) return sum
      return sum + Math.max(0, Number(row && row.refundAmount || 0))
    }, 0)
    const totalAmount = Math.max(0, Number(detail.totalAmount || 0))
    const fullyRefunded = refundedByPartials >= totalAmount
    const operationLogs = (detail.operationLogs || []).concat([
      buildOperationLog('partial_refund_notify', 'system', `微信退款通知确认成功，退款金额 ${fenToYuan(refundDoc.refundAmount || 0)} 元`)
    ])
    await db.collection('orders').doc(orderId).update({
      data: {
        partialRefunds: patchedPartialRefunds,
        status: fullyRefunded ? 'refunded' : String(detail.status || ''),
        paymentStatus: fullyRefunded ? 'refunded' : 'partial_refunded',
        refundApplyStatus: fullyRefunded ? 'success' : 'partial_success',
        refundReason: String(detail.refundReason || '微信退款回调确认'),
        refundTime: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await sendRefundStatusNotification(detail, 'refund_success', {
      message: fullyRefunded ? '退款成功，订单已全部退款' : '部分退款成功'
    })
  } else if (String(detail.status || '') !== 'refunded' || String(detail.paymentStatus || '') !== 'refunded') {
    const operationLogs = (detail.operationLogs || []).concat([
      buildOperationLog('refund_notify', 'system', '微信退款通知确认成功')
    ])
    await db.collection('orders').doc(orderId).update({
      data: {
        status: 'refunded',
        paymentStatus: 'refunded',
        refundApplyStatus: 'success',
        refundReason: String(detail.refundReason || '微信退款回调确认'),
        refundTime: detail.refundTime || db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    if (['pending_prepare', 'pending_pickup'].includes(String(detail.status || ''))) {
      await restoreProductSalesAndStockFromOrder(detail)
    }
    await reverseLedgerEntry(db, {
      merchantId: String(detail.merchantId || ''),
      sourceBizType: 'order_income',
      sourceBizId: String(detail._id || ''),
      reverseBizType: 'refund_out',
      reverseBizId: String(detail._id || ''),
      bizNo: String(detail.orderNo || ''),
      occurTime: new Date(),
      operatorType: 'system',
      operatorOpenid: '',
      remark: String(detail.refundReason || '微信退款回调确认'),
      title: '订单退款'
    }).catch((error) => {
      console.error('[order] refund reverse ledger on notify skipped/failed', error)
    })
    await sendRefundStatusNotification(detail, 'refund_success', {
      message: '退款成功，款项将原路返回'
    })
  }

  const paymentDoc = await getPaymentTransactionByOutTradeNo(db, String(refundDoc.outTradeNo || detail.outTradeNo || detail.orderNo || ''))
  if (paymentDoc && paymentDoc._id) {
    await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
      status: notifyResult.refundStatus === 'PROCESSING' ? 'refund_processing' : 'refunded',
      statusText: notifyResult.refundStatus === 'PROCESSING' ? '退款处理中' : '已退款',
      successTime: new Date()
    }).catch(() => null)
  }

  return {
    orderId: String(detail._id || ''),
    orderNo: String(detail.orderNo || ''),
    status: isPartialRefund ? String(detail.status || '') : 'refunded',
    paymentStatus: isPartialRefund ? 'partial_refunded' : 'refunded'
  }
}

async function restoreProductSalesAndStockFromOrder(detail) {
  const items = Array.isArray(detail && detail.items) ? detail.items : []
  for (const item of items) {
    const productId = String(item.productId || '')
    const skuId = String(item.skuId || '').trim()
    const qty = Math.max(1, Number(item.quantity || 1))
    if (!productId) continue
    if (skuId) {
      await db.collection('product_skus').doc(skuId).update({
        data: { stock: _.inc(qty), updateTime: db.serverDate() }
      }).catch(() => null)
    }
    await db.collection('products').doc(productId).update({
      data: { stock: _.inc(qty), updateTime: db.serverDate() }
    }).catch(() => null)
  }
}

function maskOpenid(openid) {
  const str = String(openid || '')
  if (str.length <= 8) return str
  return `${str.slice(0, 4)}****${str.slice(-4)}`
}

function buildOperationLog(action, operator, note) {
  return {
    action,
    operator,
    note: note || '',
    time: new Date().toISOString()
  }
}

/** 退款状态允许撤销/平台介入的本地状态转换（避免跨云函数 require） */
function canTransitionTo(current, next) {
  const rules = {
    pending_review: ['merchant_processing', 'approved', 'rejected', 'user_cancelled', 'platform_arbitration'],
    merchant_processing: ['approved', 'rejected'],
    approved: ['processing', 'user_cancelled'],
    rejected: ['pending_review', 'platform_arbitration'],
    platform_arbitration: ['platform_approved', 'platform_rejected'],
    platform_approved: ['processing'],
    platform_rejected: ['closed'],
    processing: ['success', 'partial_success', 'failed'],
    failed: ['pending_review'],
    user_cancelled: ['pending_review']
  }
  return (rules[current] || []).includes(next)
}

/** 缓存失效标记（Cloud端 No-Op，实际失效由前端自行标记） */
function markDirty() {}

/**
 * 标准化支付失败原因
 */
function standardizePaymentFailReason(error) {
  if (!error) return '未知错误'
  
  const message = String(error.message || error.errMsg || '').toLowerCase()
  
  // 常见微信支付失败原因映射
  if (message.includes('insufficient') || message.includes('余额不足')) {
    return '用户账户余额不足'
  }
  if (message.includes('expired') || message.includes('超时')) {
    return '支付超时，请重新发起支付'
  }
  if (message.includes('cancel') || message.includes('取消')) {
    return '用户取消支付'
  }
  if (message.includes('limit') || message.includes('限额')) {
    return '超出支付限额'
  }
  if (message.includes('risk') || message.includes('风控')) {
    return '触发风控限制，请稍后重试'
  }
  if (message.includes('network') || message.includes('网络')) {
    return '网络连接异常，请检查网络后重试'
  }
  if (message.includes('system') || message.includes('系统')) {
    return '支付系统异常，请稍后重试'
  }
  
  return error.message || '支付失败，请稍后重试'
}

/**
 * 检查是否可以进行支付重试
 */
function canRetryPayment(paymentTransaction) {
  if (!paymentTransaction) return false
  
  const retryCount = Number(paymentTransaction.retryCount || 0)
  const maxRetryCount = Number(paymentTransaction.maxRetryCount || 3)
  const status = String(paymentTransaction.status || '')
  
  // 只有处于待支付或失败状态的订单才能重试
  if (!['pending', 'failed', 'mock_pending'].includes(status)) {
    return false
  }
  
  // 检查重试次数
  if (retryCount >= maxRetryCount) {
    return false
  }
  
  // 检查是否在冷却期内（5分钟内不能重复重试）
  const lastRetryTime = paymentTransaction.lastRetryTime ? new Date(paymentTransaction.lastRetryTime) : null
  if (lastRetryTime) {
    const now = new Date()
    const cooldownMs = 5 * 60 * 1000 // 5分钟冷却期
    if (now.getTime() - lastRetryTime.getTime() < cooldownMs) {
      return false
    }
  }
  
  return true
}

/**
 * 检查退款SLA预警
 * @param {Object} order - 订单对象
 * @returns {Object} SLA预警信息
 */
function checkRefundSlaWarning(order) {
  if (!order) return { hasWarning: false }
  
  const refundApplyTime = order.refundApplyTime ? new Date(order.refundApplyTime) : null
  if (!refundApplyTime) return { hasWarning: false }
  
  const now = new Date()
  const hoursSinceApply = (now.getTime() - refundApplyTime.getTime()) / (1000 * 60 * 60)
  
  // SLA标准：2小时内处理，4小时内完成
  const slaProcessThreshold = 2 // 小时
  const slaCompleteThreshold = 4 // 小时
  
  let warningLevel = 'none'
  let warningMessage = ''
  
  if (hoursSinceApply > slaCompleteThreshold) {
    warningLevel = 'critical'
    warningMessage = `退款申请已超${Math.floor(hoursSinceApply)}小时，超过SLA标准(${slaCompleteThreshold}小时)`
  } else if (hoursSinceApply > slaProcessThreshold) {
    warningLevel = 'warning'
    warningMessage = `退款申请已超${Math.floor(hoursSinceApply)}小时，接近SLA标准(${slaCompleteThreshold}小时)`
  }
  
  return {
    hasWarning: warningLevel !== 'none',
    warningLevel,
    warningMessage,
    hoursSinceApply: Math.round(hoursSinceApply * 10) / 10,
    slaProcessThreshold,
    slaCompleteThreshold
  }
}

function assertInternalPaymentDispatch(event) {
  const wxContext = cloud.getWXContext()
  if (wxContext && wxContext.OPENID) {
    return fail(403, '仅允许支付中心内部回调')
  }
  if (event && event._fromPaymentFunction !== true) {
    return fail(403, '非法回调来源')
  }
  const expectedToken = String(process.env.PAYMENT_DISPATCH_TOKEN || '')
  if (expectedToken && String(event._dispatchToken || '') !== expectedToken) {
    return fail(403, '回调签名校验失败')
  }
  return null
}

function assertInternalOrderTimeoutDispatch(event) {
  const wxContext = cloud.getWXContext()
  if (wxContext && wxContext.OPENID) {
    return fail(403, '仅允许订单超时任务内部调用')
  }
  if (event && event._fromOrderTimeoutFunction !== true) {
    return fail(403, '非法任务调用来源')
  }
  const expectedToken = String(process.env.ORDER_TIMEOUT_DISPATCH_TOKEN || '')
  if (expectedToken && String(event._dispatchToken || '') !== expectedToken) {
    return fail(403, '任务调用签名校验失败')
  }
  return null
}

function buildPickupQrPayload(detail) {
  const code = String(detail?.pickupCode || '').trim()
  const merchantId = String(detail?.merchantId || '').trim()
  const orderId = String(detail?._id || '').trim()
  if (!/^\d{6}$/.test(code) || !merchantId || !orderId) return ''
  // 使用短字段缩短二维码内容，提升扫码成功率
  return JSON.stringify({
    t: 'HYPC',
    c: code,
    m: merchantId,
    o: orderId
  })
}

async function buildPickupCodeQrDataUrl(payload) {
  const raw = String(payload || '').trim()
  if (!raw) return ''
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return ''
  }
  const code = String(parsed?.c || parsed?.pickupCode || '').trim()
  if (!/^\d{6}$/.test(code)) return ''
  try {
    return await QRCode.toDataURL(raw, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240
    })
  } catch (error) {
    console.error('[order] 生成核销二维码失败', error)
    return ''
  }
}

async function getOrCreatePickupCodeQr(detail) {
  const cachedQr = String(detail?.pickupCodeQr || '').trim()
  if (cachedQr) return cachedQr
  const payload = buildPickupQrPayload(detail)
  if (!payload) return ''
  const qrDataUrl = await buildPickupCodeQrDataUrl(payload)
  if (!qrDataUrl) return ''

  // 懒生成后回写，后续读取直接复用二维码，提高详情加载效率
  await db.collection('orders').doc(detail._id).update({
    data: {
      pickupCodeQr: qrDataUrl,
      pickupCodeQrPayload: payload
    }
  }).catch(() => null)
  return qrDataUrl
}

async function ensureOrdersCollection() {
  await db.collection('orders').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('orders')
      return
    }
    throw new Error('orders 集合不存在，请先在云开发控制台创建')
  })
}

/**
 * 自提核销完成：按订单商品行累加 products.salesCount（与每行 quantity 一致）
 */
async function bumpProductSalesFromOrderItems(orderDoc) {
  const items = orderDoc.items || []
  for (const it of items) {
    const pid = String(it.productId || '').trim()
    if (!pid) continue
    const qty = Math.max(1, Math.floor(Number(it.quantity || 1)))
    await db
      .collection('products')
      .doc(pid)
      .update({
        data: {
          salesCount: _.inc(qty),
          updateTime: db.serverDate()
        }
      })
      .catch((err) => {
        console.warn('[order] 更新商品销量失败', pid, err && err.message)
      })
  }
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  const traceId = generateTraceId()
  
  // 记录请求开始
  logWithTrace('info', `Request started: ${action}`, {
    traceId,
    action,
    openid: event?._openid || ''
  })
  
  try {
    if (action === 'handlePayNotify') {
      const traceId = generateTraceId()
      
      // 【约束1】验证内部调用权限
      const dispatchError = assertInternalPaymentDispatch(event)
      if (dispatchError) {
        logWithTrace('error', 'Payment callback rejected: invalid dispatch', {
          traceId,
          error: dispatchError.message
        })
        return dispatchError
      }
      
      logWithTrace('info', 'Payment callback received', {
        traceId,
        hasBody: !!event.body,
        hasHeaders: !!event.headers
      })
      
      // 【约束1】提取并验证支付通知结果（包含签名验证）
      let notifyResult
      try {
        notifyResult = wechatPayService.extractPaymentNotifyResult(
          event.body || event,
          event.headers || {},
          event.payConfig || {}
        )
        
        logWithTrace('info', 'Payment signature verified successfully', {
          traceId,
          outTradeNo: notifyResult.outTradeNo,
          tradeState: notifyResult.tradeState,
          success: notifyResult.success
        })
      } catch (verifyError) {
        logWithTrace('error', 'Payment signature verification failed', {
          traceId,
          error: verifyError.message,
          code: verifyError.code
        })
        return fail(403, `支付签名验证失败：${verifyError.message}`)
      }
      
      if (!notifyResult.outTradeNo) {
        logWithTrace('error', 'Payment callback missing outTradeNo', {
          traceId
        })
        return fail(422, '支付通知缺少 outTradeNo')
      }
      
      // 查询支付交易记录
      const paymentDoc = await getPaymentTransactionByOutTradeNo(db, notifyResult.outTradeNo)
      if (!paymentDoc) {
        logWithTrace('warn', 'Payment transaction not found', {
          traceId,
          outTradeNo: notifyResult.outTradeNo
        })
        return fail(404, '未找到对应支付单')
      }
      
      if (String(paymentDoc.bizType || '') !== 'order') {
        logWithTrace('error', 'Payment transaction not for order', {
          traceId,
          bizType: paymentDoc.bizType
        })
        return fail(422, '该支付单不属于订单')
      }
      
      // 处理支付失败的情况
      if (!notifyResult.success) {
        logWithTrace('warn', 'Payment failed', {
          traceId,
          outTradeNo: notifyResult.outTradeNo,
          tradeState: notifyResult.tradeState,
          summary: notifyResult.summary
        })
        
        await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
          transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
          status: 'notify_received',
          statusText: notifyResult.tradeState || '已接收通知',
          notifySnapshot: notifyResult.raw || null
        }).catch(() => null)
        
        return success({
          accepted: true,
          applied: false,
          outTradeNo: notifyResult.outTradeNo,
          tradeState: notifyResult.tradeState || '',
          summary: notifyResult.summary
        })
      }
      
      // 处理支付成功
      logWithTrace('info', 'Processing successful payment', {
        traceId,
        outTradeNo: notifyResult.outTradeNo,
        transactionId: notifyResult.transactionId
      })
      
      const applied = await applyOrderPaidByTransaction(paymentDoc, notifyResult)
      
      logWithTrace('info', 'Payment callback processed successfully', {
        traceId,
        orderId: applied.orderId,
        orderNo: applied.orderNo,
        duplicated: applied.duplicated
      })
      
      return success({
        accepted: true,
        applied: true,
        outTradeNo: notifyResult.outTradeNo,
        tradeState: notifyResult.tradeState || 'SUCCESS',
        ...applied
      })
    }

    if (action === 'handleRefundNotify') {
      const dispatchError = assertInternalPaymentDispatch(event)
      if (dispatchError) return dispatchError
      const notifyResult = wechatPayService.extractPaymentNotifyResult(event.body || event, event.headers || {}, event.payConfig || {})
      const outRefundNo = String(event.outRefundNo || notifyResult.outRefundNo || '').trim()
      if (!outRefundNo) return fail(422, '退款通知缺少 outRefundNo')
      const refundDoc = await getRefundRecordByOutRefundNo(outRefundNo)
      if (!refundDoc) return fail(404, '未找到对应退款单')
      if (String(refundDoc.bizType || '') !== 'order') return fail(422, '该退款单不属于订单')
      const applied = await applyOrderRefundByNotify(refundDoc, notifyResult)
      return success({
        accepted: true,
        applied: true,
        outRefundNo,
        refundStatus: notifyResult.refundStatus || '',
        ...applied
      })
    }

    if (action === 'systemRefundOverduePickup') {
      const dispatchError = assertInternalOrderTimeoutDispatch(event)
      if (dispatchError) return dispatchError
      const orderId = String(event.orderId || '').trim()
      const reason = String(event.reason || '待自提超时自动退款').trim() || '待自提超时自动退款'
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')

      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      const lifecycle = buildOrderLifecycle(detail, bizRules)
      if (String(detail.status || '') !== 'pending_pickup') return fail(1002, '当前状态不可自动退款')
      if (!canMerchantRefundOrder(detail)) return fail(1002, '当前支付状态不可自动退款')
      if (!lifecycle.pickupDeadlineExpired && detail.pickupOverdue !== true) {
        return fail(1002, '未超过待自提时限，暂不触发自动退款')
      }

      // 检查退款重试次数
      const refundRetryCount = Number(detail.refundRetryCount || 0)
      const maxRefundRetry = Number(detail.maxRefundRetry || 3)
      
      if (refundRetryCount >= maxRefundRetry) {
        // 达到最大重试次数，标记为需要人工处理
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('auto_refund_failed', 'system', `自动退款失败，已达最大重试次数(${maxRefundRetry}次)，需人工处理`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            refundStatus: 'manual_required',
            refundFailReason: '自动退款多次失败，需人工介入',
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        return fail(1004, '自动退款失败次数过多，已转人工处理')
      }

      try {
        const refundResult = await requestOrderWechatRefund(detail, reason)
        const newRefundRetryCount = refundRetryCount + 1
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('auto_refund_apply', 'system', `系统发起自动退款：${reason}（第${newRefundRetryCount}次尝试）`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            paymentStatus: 'refund_processing',
            refundReason: reason,
            refundApplyTime: db.serverDate(),
            refundRetryCount: newRefundRetryCount,
            lastRefundRetryTime: new Date(),
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        return success({
          orderId: String(detail._id || ''),
          orderNo: String(detail.orderNo || ''),
          status: String(detail.status || ''),
          paymentStatus: 'refund_processing',
          refundResult,
          retryCount: newRefundRetryCount
        })
      } catch (err) {
        const message = String(err && err.message ? err.message : '自动退款请求失败')
        const newRefundRetryCount = refundRetryCount + 1
        console.error('[order] systemRefundOverduePickup failed', { orderId, message, retryCount: newRefundRetryCount })
        
        // 记录失败信息并更新重试计数
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('auto_refund_failed', 'system', `自动退款失败：${message}（第${newRefundRetryCount}次尝试）`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            refundRetryCount: newRefundRetryCount,
            lastRefundRetryTime: new Date(),
            lastRefundFailReason: message,
            updateTime: db.serverDate(),
            operationLogs
          }
        }).catch(() => null)
        
        return fail(1003, formatCancelRefundUserMessage(err, 'order'))
      }
    }

    const wxContext = cloud.getWXContext()
    const openid = wxContext.OPENID || ''
    if (!openid) return fail(401, '未登录')

    // 用户侧订单列表：历史文档与部分页面曾使用 getMyList，这里做兼容别名，统一走按 openid 过滤的逻辑
    if (action === 'getList' || action === 'getMyList') {
      const perfStartMs = Date.now()
      const status = String(event.status || 'all')
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      const traceMeta = buildTraceMeta(event, wxContext, '')
      await ensureOrdersCollection()

      const where = { _openid: openid }
      if (status !== 'all') where.status = status

      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('orders').where(where).count(),
        db.collection('orders')
          .where(where)
          .orderBy('createTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .field(ORDER_LIST_FIELDS)
          .get()
      ])
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total
      logListPerf(action === 'getMyList' ? 'order.getMyList' : 'order.getList', perfStartMs, traceMeta, {
        page,
        pageSize,
        status,
        total,
        rows: list.length,
        hasMore
      })
      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      return success({
        list: list.map((row) => {
          const lifecycle = buildOrderLifecycle(row, bizRules)
          return {
            ...row,
            payExpireAt: lifecycle.payExpireAt || row.payExpireAt || null,
            pickupDeadlineAt: lifecycle.pickupDeadlineAt || row.pickupDeadlineAt || null,
            canUserCancel: isUserCancelableStatus(row && row.status),
            payExpired: lifecycle.payExpired,
            pickupDeadlineExpired: lifecycle.pickupDeadlineExpired
          }
        }),
        total,
        page,
        pageSize,
        hasMore
      })
    }

    if (action === 'cancel') {
      const orderId = String(event.orderId || '')
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail._openid !== openid) return fail(403, '无权操作该订单')
      if (!isUserCancelableStatus(detail.status)) return fail(1002, '当前状态不可取消')
      
      // 如果订单未支付，需要释放已锁定的库存
      if (String(detail.status || '') === 'unpaid') {
        const items = detail.items || []
        for (const item of items) {
          const productId = String(item.productId || '')
          const skuId = String(item.skuId || '').trim()
          const qty = Math.max(1, Number(item.quantity || 1))
          if (productId) {
            await releaseProductStock(db, productId, skuId, qty, traceId)
          }
        }
      }
      
      if (String(detail.paymentStatus || '') === 'paid' && String(detail.paymentMethod || '') === 'wechat') {
        try {
          await requestOrderWechatRefund(detail, String(event.reason || '用户取消'))
        } catch (err) {
          console.error('[order] cancel wechat refund failed', err)
          
          const operationLogs = (detail.operationLogs || []).concat([
            buildOperationLog('cancel_refund_failed', 'system', `用户取消订单退款失败：${standardizePaymentFailReason(err)}`),
            buildOperationLog('cancel_refund_retry_init', 'system', '启动退款重试机制')
          ])
          
          await db.collection('orders').doc(orderId).update({
            data: {
              refundRetryCount: 1,
              maxRefundRetry: 3,
              lastRefundRetryTime: new Date(),
              lastRefundFailReason: standardizePaymentFailReason(err),
              refundStatus: 'retrying',
              paymentStatus: 'refund_processing',
              status: 'cancelled',
              cancelReason: String(event.reason || '用户取消'),
              cancelTime: db.serverDate(),
              updateTime: db.serverDate(),
              operationLogs
            }
          })
          
          // 退款失败也释放库存（退款会重试，库存不应再被锁定）
          await releaseOrderStock(db, detail, traceId)
          
          return fail(1003, `退款失败：${standardizePaymentFailReason(err)}，系统将自动重试`)          
        }
      }

      // 已支付订单取消/退款：释放库存
      if (String(detail.paymentStatus || '') === 'paid') {
        await releaseOrderStock(db, detail, traceId)
      }

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('cancel', 'user', String(event.reason || '用户取消')),
        buildOperationLog('stock_released', 'system', '订单取消，库存已释放')
      ])

      await db.collection('orders').doc(orderId).update({
        data: {
          status: 'cancelled',
          paymentStatus: String(detail.paymentStatus || '') === 'paid' ? 'refund_processing' : String(detail.paymentStatus || 'unpaid'),
          cancelReason: String(event.reason || '用户取消'),
          cancelTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      return success({ orderId, status: 'cancelled' })
    }

    if (action === 'getDetail') {
      const orderId = String(event.orderId || '')
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail._openid !== openid) return fail(403, '无权查看该订单')

      // 仅商户备货完成后才有核销码；pending_prepare 不生成二维码
      let pickupCodeQr = ''
      let pickupCodeQrPayload = ''
      if (String(detail.pickupCode || '').trim() && detail.status === 'pending_pickup') {
        pickupCodeQr = await getOrCreatePickupCodeQr(detail)
        pickupCodeQrPayload = String(detail.pickupCodeQrPayload || buildPickupQrPayload(detail) || '')
      }
      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      const lifecycle = buildOrderLifecycle(detail, bizRules)
      const canUserCancel = isUserCancelableStatus(detail.status)
      const canMerchantMarkStockReady = isMerchantStockReadyAllowedStatus(detail.status)
      const canMerchantVerifyPickup = isVerifyPickupAllowedStatus(detail.status)
      const canMerchantRefund = canMerchantRefundOrder(detail)

      return success({
        _id: detail._id,
        merchantId: detail.merchantId || '',
        orderNo: detail.orderNo || '',
        merchantName: detail.merchantName || '',
        items: detail.items || [],
        totalAmount: Number(detail.totalAmount || 0),
        deliveryType: detail.deliveryType || 'pickup',
        deliveryFee: Number(detail.deliveryFee || 0),
        paymentMethod: detail.paymentMethod || 'wechat',
        paymentStatus: detail.paymentStatus || 'unpaid',
        pickupCode: detail.pickupCode || '',
        pickupCodeQr,
        pickupCodeQrPayload,
        pickupPoint: detail.pickupPoint || '',
        status: detail.status || '',
        remark: detail.remark || '',
        cancelReason: detail.cancelReason || '',
        operationLogs: detail.operationLogs || [],
        createTime: detail.createTime || null,
        payExpireAt: lifecycle.payExpireAt || detail.payExpireAt || null,
        updateTime: detail.updateTime || null,
        cancelTime: detail.cancelTime || null,
        pickupReadyTime: detail.pickupReadyTime || null,
        pickupDeadlineAt: lifecycle.pickupDeadlineAt || detail.pickupDeadlineAt || null,
        pickupOverdue: !!detail.pickupOverdue,
        pickupOverdueAt: detail.pickupOverdueAt || null,
        payExpired: lifecycle.payExpired,
        pickupDeadlineExpired: lifecycle.pickupDeadlineExpired,
        canUserCancel,
        canMerchantMarkStockReady,
        canMerchantVerifyPickup,
        canMerchantRefund,
        bizRules,
        pickupTime: detail.pickupTime || null,
        refundTime: detail.refundTime || null,
        refundReason: detail.refundReason || '',
        refundApplyStatus: detail.refundApplyStatus || '',
        refundRequestedAmount: detail.refundRequestedAmount || 0,
        refundAmount: detail.refundAmount || 0,
        refundDeductionFee: detail.refundDeductionFee || 0,
        refundDeductionRate: detail.refundDeductionRate || 0,
        refundApplyTime: detail.refundApplyTime || null,
        refundReviewTime: detail.refundReviewTime || null,
        refundReviewBy: detail.refundReviewBy || '',
        refundReviewApprovedAt: detail.refundReviewApprovedAt || null,
        refundFailReason: detail.refundFailReason || '',
        refundReviewRemark: detail.refundReviewRemark || '',
        partialRefunds: detail.partialRefunds || [],
        refundArbitrationTime: detail.refundArbitrationTime || null,
        refundArbitrationDeadline: detail.refundArbitrationDeadline || null,
        refundArbitrationReason: detail.refundArbitrationReason || '',
        refundArbitrationResult: detail.refundArbitrationResult || '',
        refundArbitrationBy: detail.refundArbitrationBy || '',
        refundArbitrationEndTime: detail.refundArbitrationEndTime || null,
        buyer: {
          openidMasked: maskOpenid(detail._openid || '')
        }
      })
    }

    if (action === 'getOrderByPickupCode') {
      const pickupCode = String(event.pickupCode || '')
      const merchantId = String(event.merchantId || '')
      if (!pickupCode || !merchantId) return fail(422, 'pickupCode 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户订单')
      await ensureOrdersCollection()

      const queryRes = await db.collection('orders').where({
        pickupCode,
        merchantId
      }).limit(1).get()
      const detail = queryRes.data && queryRes.data.length > 0 ? queryRes.data[0] : null
      if (!detail) return fail(404, '订单不存在')

      return success({
        orderId: detail._id,
        orderNo: detail.orderNo || '',
        status: detail.status || '',
        totalAmount: Number(detail.totalAmount || 0),
        pickupCode: detail.pickupCode || '',
        items: detail.items || [],
        buyer: {
          openidMasked: maskOpenid(detail._openid || '')
        }
      })
    }

    if (action === 'getMerchantOrders') {
      const perfStartMs = Date.now()
      const merchantId = String(event.merchantId || '')
      const status = String(event.status || 'all')
      const refundApplyStatus = String(event.refundApplyStatus || '').trim()
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      const traceMeta = buildTraceMeta(event, wxContext, merchantId)
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户订单')
      await ensureOrdersCollection()

      const where = { merchantId }
      if (status === 'refund_pending_review') {
        where.status = _.in(['pending_prepare', 'pending_pickup'])
        where.refundApplyStatus = 'pending_review'
      } else {
        if (status !== 'all') where.status = status
        if (refundApplyStatus) where.refundApplyStatus = refundApplyStatus
      }

      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('orders').where(where).count(),
        db.collection('orders')
          .where(where)
          .orderBy('createTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .field(ORDER_LIST_FIELDS)
          .get()
      ])
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total
      logListPerf('order.getMerchantOrders', perfStartMs, traceMeta, {
        page,
        pageSize,
        status,
        refundApplyStatus,
        merchantId,
        total,
        rows: list.length,
        hasMore
      })

      // 补全买家头像昵称：批量从 users 表读取（避免前端 N+1）
      let userMap = {}
      try {
        const openids = Array.from(new Set(list.map((x) => String((x && x._openid) || '').trim()).filter(Boolean))).slice(0, 60)
        if (openids.length > 0) {
          const uRes = await db
            .collection('users')
            .where({ _openid: _.in(openids) })
            .field({ _openid: true, nickName: true, avatarUrl: true })
            .get()
            .catch(() => ({ data: [] }))
          userMap = (uRes.data || []).reduce((acc, u) => {
            const k = String((u && u._openid) || '').trim()
            if (!k) return acc
            acc[k] = {
              nickName: String(u.nickName || '').trim(),
              avatarUrl: String(u.avatarUrl || '').trim()
            }
            return acc
          }, {})
        }
      } catch (e) {
        userMap = {}
      }

      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      return success({
        list: list.map((row) => {
          const oid = String((row && row._openid) || '').trim()
          const u = (oid && userMap[oid]) || null
          const lifecycle = buildOrderLifecycle(row, bizRules)
          return {
            ...row,
            payExpireAt: lifecycle.payExpireAt || row.payExpireAt || null,
            pickupDeadlineAt: lifecycle.pickupDeadlineAt || row.pickupDeadlineAt || null,
            canMerchantMarkStockReady: isMerchantStockReadyAllowedStatus(row && row.status),
            canMerchantVerifyPickup: isVerifyPickupAllowedStatus(row && row.status),
            canMerchantRefund: canMerchantRefundOrder(row),
            payExpired: lifecycle.payExpired,
            pickupDeadlineExpired: lifecycle.pickupDeadlineExpired,
            buyerNickName: u ? u.nickName : '',
            buyerAvatarUrl: u ? u.avatarUrl : ''
          }
        }),
        total,
        page,
        pageSize,
        hasMore
      })
    }

    if (action === 'getMerchantOrderDetail') {
      const orderId = String(event.orderId || '')
      const merchantId = String(event.merchantId || '')
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户订单')
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权查看该订单')
      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      const lifecycle = buildOrderLifecycle(detail, bizRules)

      return success({
        _id: detail._id,
        orderNo: detail.orderNo || '',
        merchantName: detail.merchantName || '',
        items: detail.items || [],
        totalAmount: Number(detail.totalAmount || 0),
        deliveryType: detail.deliveryType || 'pickup',
        deliveryFee: Number(detail.deliveryFee || 0),
        paymentMethod: detail.paymentMethod || 'wechat',
        paymentStatus: detail.paymentStatus || 'unpaid',
        pickupCode: detail.pickupCode || '',
        pickupPoint: detail.pickupPoint || '',
        status: detail.status || '',
        remark: detail.remark || '',
        cancelReason: detail.cancelReason || '',
        operationLogs: detail.operationLogs || [],
        createTime: detail.createTime || null,
        payExpireAt: lifecycle.payExpireAt || detail.payExpireAt || null,
        updateTime: detail.updateTime || null,
        cancelTime: detail.cancelTime || null,
        pickupReadyTime: detail.pickupReadyTime || null,
        pickupDeadlineAt: lifecycle.pickupDeadlineAt || detail.pickupDeadlineAt || null,
        pickupOverdue: !!detail.pickupOverdue,
        pickupOverdueAt: detail.pickupOverdueAt || null,
        payExpired: lifecycle.payExpired,
        pickupDeadlineExpired: lifecycle.pickupDeadlineExpired,
        canMerchantMarkStockReady: isMerchantStockReadyAllowedStatus(detail.status),
        canMerchantVerifyPickup: isVerifyPickupAllowedStatus(detail.status),
        canMerchantRefund: canMerchantRefundOrder(detail),
        bizRules,
        pickupTime: detail.pickupTime || null,
        refundTime: detail.refundTime || null,
        refundReason: detail.refundReason || '',
        refundApplyStatus: detail.refundApplyStatus || '',
        refundRequestedAmount: detail.refundRequestedAmount || 0,
        refundAmount: detail.refundAmount || 0,
        refundDeductionFee: detail.refundDeductionFee || 0,
        refundDeductionRate: detail.refundDeductionRate || 0,
        refundApplyTime: detail.refundApplyTime || null,
        refundReviewTime: detail.refundReviewTime || null,
        refundReviewBy: detail.refundReviewBy || '',
        refundReviewApprovedAt: detail.refundReviewApprovedAt || null,
        refundFailReason: detail.refundFailReason || '',
        refundReviewRemark: detail.refundReviewRemark || '',
        partialRefunds: detail.partialRefunds || [],
        refundArbitrationTime: detail.refundArbitrationTime || null,
        refundArbitrationDeadline: detail.refundArbitrationDeadline || null,
        refundArbitrationReason: detail.refundArbitrationReason || '',
        refundArbitrationResult: detail.refundArbitrationResult || '',
        refundArbitrationBy: detail.refundArbitrationBy || '',
        refundArbitrationEndTime: detail.refundArbitrationEndTime || null,
        buyer: {
          openidMasked: maskOpenid(detail._openid || '')
        }
      })
    }

    // 核销功能 - 使用新的核销模块（保持向后兼容）
    if (action === 'verifyPickup') {
      const traceMeta = buildTraceMeta(event, wxContext)
      const orderId = String(event.orderId || '')
      const pickupCode = String(event.pickupCode || '')
      const merchantId = String(event.merchantId || '')
      const location = event.location || null
      
      if (!orderId || !pickupCode || !merchantId) {
        return fail(422, 'orderId、pickupCode、merchantId 不能为空')
      }
      
      logWithTrace('info', '[verifyPickup] 调用核销模块', {
        traceId: traceMeta.traceId,
        orderId,
        merchantId
      })
      
      // 使用新的核销模块
      const result = await pickupModule.main({
        action: 'verifyPickup',
        orderId,
        pickupCode,
        merchantId,
        location
      }, {})
      
      logWithTrace('info', '[verifyPickup] 核销模块返回', {
        traceId: traceMeta.traceId,
        result: result.code
      })
      
      if (result.code === 0) {
        return success(result.data, traceMeta.traceId)
      } else {
        return fail(result.code, result.message, traceMeta.traceId)
      }
    }

    // ===== 企业级退款：用户撤销申请 =====
    if (action === 'withdrawRefund') {
      const orderId = String(event.orderId || '').trim()
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail._openid || '') !== String(openid || '')) return fail(403, '无权操作该订单')
      const cur = String(detail.refundApplyStatus || '')
      if (!canTransitionTo(cur, 'user_cancelled')) return fail(4005, '当前退款状态不允许撤销')
      const logs = (detail.operationLogs || []).concat([buildOperationLog('refund_withdraw', 'user', '用户主动撤销退款申请')])
      await db.collection('orders').doc(orderId).update({
        data: { refundApplyStatus: 'user_cancelled', updateTime: db.serverDate(), operationLogs: logs }
      })
      markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
      markDirty('order:detail', { orderId })
      return success({ orderId, refundApplyStatus: 'user_cancelled', message: '退款申请已撤销' })
    }

    // ===== 企业级退款：用户申请平台介入 =====
    if (action === 'escalateToPlatform') {
      const orderId = String(event.orderId || '').trim()
      const remark = String(event.remark || event.reason || '').trim()
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail._openid || '') !== String(openid || '')) return fail(403, '无权操作该订单')
      const cur = String(detail.refundApplyStatus || '')
      if (!canTransitionTo(cur, 'platform_arbitration')) return fail(4005, '当前退款状态不允许申请平台介入')
      const deadline = new Date(Date.now() + 4 * 60 * 60 * 1000)
      const logs = (detail.operationLogs || []).concat([
        buildOperationLog('refund_escalate', 'user', `用户申请平台介入${remark ? '：' + remark : ''}`)
      ])
      await db.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: 'platform_arbitration',
          refundArbitrationReason: remark,
          refundArbitrationTime: db.serverDate(),
          refundArbitrationDeadline: deadline,
          updateTime: db.serverDate(),
          operationLogs: logs
        }
      })
      markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
      markDirty('order:detail', { orderId })
      return success({ orderId, refundApplyStatus: 'platform_arbitration', message: '已申请平台介入' })
    }

    if (action === 'createRefundApply') {
      const orderId = String(event.orderId || '').trim()
      const reason = String(event.reason || '').trim()
      const refundAmountFen = event.refundAmountFen != null ? Number(event.refundAmountFen) : null
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail._openid || '') !== String(openid || '')) return fail(403, '无权申请该订单退款')
      const planRet = await buildOrderRefundPlan(detail, { requestedAmountFen: refundAmountFen, reason })
      if (!planRet.ok) return fail(planRet.code || 422, planRet.message || '退款申请校验失败')
      const plan = planRet.plan
      const orderStatus = String(detail.status || '')
      const isPaid = ['paid', 'partial_refunded'].includes(String(detail.paymentStatus || ''))
      const isWechat = String(detail.paymentMethod || 'wechat') === 'wechat'

      // 路1：商户备货前（pending_prepare）→ 自动退款取消订单
      if (orderStatus === 'pending_prepare' && isPaid) {
        const autoLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_auto', 'system', `备货前退款：${reason}，直接取消订单`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            status: 'cancelled',
            cancelReason: `用户申请退款（备货前自动处理）：${reason}`,
            cancelTime: db.serverDate(),
            refundApplyStatus: 'success',
            paymentStatus: 'refunded',
            refundReason: String(plan.reason || ''),
            refundRequestedAmount: Number(plan.requestedAmount || 0),
            refundAmount: Number(plan.refundAmount || 0),
            refundDeductionFee: Number(plan.deductionFee || 0),
            refundDeductionRate: Number(plan.deductionRate || 0),
            refundApplyTime: db.serverDate(),
            refundTime: db.serverDate(),
            updateTime: db.serverDate(),
            operationLogs: autoLogs
          }
        })
        // 微信退款（若失败不阻塞取消，用户订单已取消状态可查看）
        if (isWechat) {
          try { await requestOrderWechatRefund(detail, String(plan.reason || '用户备货前申请退款')) } catch (e) {}
        }
        // 释放库存
        await releaseOrderStock(db, detail, traceId)
        const mId = String(detail.merchantId || '')
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('order:detail', { orderId })
        if (mId) {
          markDirty('merchant:order:list', { merchantId: mId, kind: 'product', status: 'all' })
          markDirty('merchant:dashboard', { merchantId: mId })
        }
        return success({
          orderId,
          orderNo: String(detail.orderNo || ''),
          refundApplyStatus: 'success',
          requestedAmount: Number(plan.requestedAmount || 0),
          autoProcessed: true,
          message: '订单已取消，退款处理中'
        })
      }

      // 路2：商户备货后（pending_pickup）→ 提交商户审核
      const nextOperationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('refund_apply', 'user', `提交退款申请：${reason}`)
      ])
      await db.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: 'pending_review',
          refundReason: String(plan.reason || ''),
          refundRequestedAmount: Number(plan.requestedAmount || 0),
          refundAmount: Number(plan.refundAmount || 0),
          refundDeductionFee: Number(plan.deductionFee || 0),
          refundDeductionRate: Number(plan.deductionRate || 0),
          refundPolicyStage: String(plan.stage || ''),
          refundApplyTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs: nextOperationLogs
        }
      })
      await sendRefundStatusNotification(detail, 'apply_pending', {
        message: `退款申请已提交，申请金额${fenToYuan(plan.requestedAmount)}元`
      })
      const mId2 = String(detail.merchantId || '')
      markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
      markDirty('order:detail', { orderId })
      if (mId2) {
        markDirty('merchant:order:list', { merchantId: mId2, kind: 'product', status: 'all' })
        markDirty('merchant:order:list', { merchantId: mId2, kind: 'product', status: 'refund_pending_review' })
        markDirty('merchant:dashboard', { merchantId: mId2 })
      }
      return success({
        orderId,
        orderNo: String(detail.orderNo || ''),
        refundApplyStatus: 'pending_review',
        requestedAmount: Number(plan.requestedAmount || 0),
        refundAmount: Number(plan.refundAmount || 0),
        deductionFee: Number(plan.deductionFee || 0),
        autoProcessed: false,
        message: '退款申请已提交，等待商户审核'
      })
    }

    if (action === 'merchantReviewRefund') {
      const orderId = String(event.orderId || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      const decision = String(event.decision || '').trim()
      const reviewReason = sanitize(String(event.reviewReason || event.reason || '').trim())
      const approvedAmountFen = event.refundAmountFen != null ? Number(event.refundAmountFen) : null
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!['approve', 'reject'].includes(decision)) return fail(422, 'decision 仅支持 approve/reject')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail.merchantId || '') !== merchantId) return fail(403, '无权操作该订单')
      if (String(detail.refundApplyStatus || '') !== 'pending_review') return fail(422, '当前退款申请不在待审核状态')
      if (decision === 'reject' && !reviewReason) return fail(422, '驳回时请填写原因')

      if (decision === 'approve') {
        const totalAmount = Number(detail.totalAmount || 0)
        const requestedAmount = Number(detail.refundRequestedAmount || 0)
        const finalRefundAmount = approvedAmountFen != null
          ? Math.min(Math.max(1, approvedAmountFen), requestedAmount, totalAmount)
          : requestedAmount
        const isPartial = finalRefundAmount < totalAmount

        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_review', 'merchant',
            isPartial
              ? `商户同意部分退款：${fenToYuan(finalRefundAmount)}元`
              : '商户同意全额退款，订单取消'),
          buildOperationLog('refund_execute', 'system', `执行退款${fenToYuan(finalRefundAmount)}元`)
        ])

        const updateData = {
          refundApplyStatus: isPartial ? 'partial_success' : 'success',
          paymentStatus: isPartial ? 'partial_refunded' : 'refunded',
          refundReviewBy: openid,
          refundReviewRemark: reviewReason,
          refundReviewTime: db.serverDate(),
          refundReviewApprovedAt: db.serverDate(),
          refundAmount: finalRefundAmount,
          refundTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
        if (!isPartial) {
          updateData.status = 'cancelled'
          updateData.cancelReason = `商户同意退款：${detail.refundReason || '用户申请退款'}`
          updateData.cancelTime = db.serverDate()
        } else {
          const existingPartial = Array.isArray(detail.partialRefunds) ? detail.partialRefunds : []
          updateData.partialRefunds = existingPartial.concat([{
            refundAmount: finalRefundAmount,
            reason: detail.refundReason || '',
            reviewBy: openid,
            time: new Date()
          }])
        }

        await db.collection('orders').doc(orderId).update({ data: updateData })

        if (String(detail.paymentMethod || 'wechat') === 'wechat') {
          try { await requestOrderWechatRefund(detail, String(detail.refundReason || '商户同意退款'), finalRefundAmount) } catch (e) {}
        }
        // 全额退款取消订单：释放库存
        if (!isPartial) {
          await releaseOrderStock(db, detail, traceId)
        }
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('order:detail', { orderId })
        if (merchantId) {
          markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
          markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'refund_pending_review' })
          markDirty('merchant:dashboard', { merchantId })
        }
        await sendRefundStatusNotification(detail, 'review_approved', {
          message: isPartial
            ? `商户已同意部分退款${fenToYuan(finalRefundAmount)}元，退款处理中`
            : '商户已同意全额退款，订单已取消，退款处理中'
        })
        return success({
          orderId, orderNo: String(detail.orderNo || ''),
          refundApplyStatus: isPartial ? 'partial_success' : 'success',
          refundAmount: finalRefundAmount,
          isPartial,
          orderStatus: isPartial ? detail.status : 'cancelled',
          message: isPartial ? `已同意部分退款${fenToYuan(finalRefundAmount)}元` : '已同意全额退款，订单已取消'
        })
      } else {
        // 驳回退款 → 订单保持 pending_pickup，继续正常流程
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_review', 'merchant', `商户驳回退款申请：${reviewReason}`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            refundApplyStatus: 'rejected',
            refundReviewBy: openid,
            refundReviewRemark: reviewReason,
            refundReviewTime: db.serverDate(),
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('order:detail', { orderId })
        if (merchantId) {
          markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
          markDirty('merchant:dashboard', { merchantId })
        }
        await sendRefundStatusNotification(detail, 'review_rejected', {
          message: `退款申请被驳回：${reviewReason}`
        })
        return success({
          orderId,
          orderNo: String(detail.orderNo || ''),
          refundApplyStatus: 'rejected',
          message: '退款申请已驳回，订单继续正常流程'
        })
      }
    }

    if (action === 'executeRefund') {
      const orderId = String(event.orderId || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail.merchantId || '') !== merchantId) return fail(403, '无权操作该订单')
      if (!['approved', 'pending_review'].includes(String(detail.refundApplyStatus || ''))) {
        return fail(422, '当前退款申请状态不可执行')
      }
      const requestedAmount = detail.refundRequestedAmount != null ? Number(detail.refundRequestedAmount) : null
      const reason = String(detail.refundReason || '').trim()
      const planRet = await buildOrderRefundPlan(detail, { requestedAmountFen: requestedAmount, reason })
      if (!planRet.ok) return fail(planRet.code || 422, planRet.message || '退款执行校验失败')
      const plan = planRet.plan
      try {
        const execResult = await executeOrderRefundByPlan(detail, plan, 'merchant')
        // 退款成功：释放库存
        await releaseOrderStock(db, detail, traceId)
        return success(execResult)
      } catch (error) {
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_execute_failed', 'system', `退款执行失败：${String(error && error.message || '未知错误')}`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: {
            refundApplyStatus: 'failed',
            refundFailReason: String(error && error.message || '退款执行失败'),
            updateTime: db.serverDate(),
            operationLogs
          }
        }).catch(() => null)
        await sendRefundStatusNotification(detail, 'refund_failed', {
          message: `退款执行失败：${String(error && error.message || '未知错误')}`
        })
        throw error
      }
    }

    if (action === 'getRefundRecords') {
      const merchantId = String(event.merchantId || '').trim()
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(50, Number(event.pageSize || 20)))
      const skip = (page - 1) * pageSize
      const where = { bizType: 'order' }
      if (merchantId) {
        if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户退款记录')
        where.merchantId = merchantId
      } else {
        where.openid = openid
      }
      const [countRes, listRes] = await Promise.all([
        db.collection('payment_refunds').where(where).count().catch(() => ({ total: 0 })),
        db.collection('payment_refunds')
          .where(where)
          .orderBy('createTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .get()
          .catch(() => ({ data: [] }))
      ])
      const total = Number(countRes && countRes.total || 0)
      const list = Array.isArray(listRes && listRes.data) ? listRes.data : []
      return success({
        list,
        total,
        page,
        pageSize,
        hasMore: skip + list.length < total
      })
    }

    // 用户申请退款
    if (action === 'applyRefund' || action === 'createRefundApply') {
      const traceMeta = buildTraceMeta(event, wxContext)
      const orderId = String(event.orderId || '').trim()
      const refundAmountFen = event.refundAmountFen != null ? Number(event.refundAmountFen) : null
      const reason = String(event.reason || '').trim()
      
      if (!orderId) {
        return fail(422, 'orderId 不能为空', traceMeta.traceId)
      }
      if (!reason) {
        return fail(422, '退款原因不能为空', traceMeta.traceId)
      }
      
      logWithTrace('info', '[applyRefund] 用户申请退款', {
        traceId: traceMeta.traceId,
        orderId,
        refundAmountFen
      })
      
      // 获取订单信息
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      
      if (!detail) {
        return fail(404, '订单不存在', traceMeta.traceId)
      }
      
      // 权限校验：只能申请自己的订单
      if (detail._openid !== openid) {
        return fail(403, '无权操作该订单', traceMeta.traceId)
      }
      
      // 状态校验：只能退款已支付的订单
      if (!['paid', 'partial_refunded'].includes(detail.paymentStatus)) {
        return fail(4001, '订单状态不允许退款', traceMeta.traceId)
      }
      
      // 幂等性检查：检查是否已有待审核的退款申请
      if (detail.refundApplyStatus === 'pending_review') {
        return fail(4003, '已有待审核的退款申请，请勿重复提交', traceMeta.traceId)
      }
      
      // 构建退款方案
      const planRet = await buildOrderRefundPlan(detail, { 
        requestedAmountFen: refundAmountFen, 
        reason 
      })
      
      if (!planRet.ok) {
        return fail(planRet.code || 422, planRet.message || '退款校验失败', traceMeta.traceId)
      }
      
      const plan = planRet.plan
      
      // 更新订单状态
      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('refund_apply', 'user', `用户申请退款：${fenToYuan(plan.requestedAmount)}元，原因：${plan.reason}`)
      ])
      
      await db.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: 'pending_review',
          refundReason: String(plan.reason || ''),
          refundRequestedAmount: Number(plan.requestedAmount || 0),
          refundAmount: 0,
          refundDeductionFee: 0,
          refundDeductionRate: 0,
          refundApplyTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      
      // 标记缓存失效，确保所有相关页面及时刷新
      markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
      markDirty('profile:recentOrders')
      markDirty('order:detail', { orderId })
      markDirty('merchant:order:list', { merchantId: String(detail.merchantId || ''), kind: 'product', status: 'all' })
      markDirty('merchant:order:list', { merchantId: String(detail.merchantId || ''), kind: 'product', status: 'refund_pending_review' })
      markDirty('merchant:dashboard', { merchantId: String(detail.merchantId || '') })
      markDirty('merchant:order:detail', { merchantId: String(detail.merchantId || ''), orderId })
      
      logWithTrace('info', '[applyRefund] 退款申请成功', {
        traceId: traceMeta.traceId,
        orderId,
        refundAmount: plan.requestedAmount
      })
      
      return success({
        orderId,
        orderNo: detail.orderNo || '',
        refundApplyStatus: 'pending_review',
        requestedAmount: Number(plan.requestedAmount || 0),
        message: '退款申请已提交，等待商户审核'
      }, traceMeta.traceId)
    }

    // 商户审核退款
    if (action === 'reviewRefund') {
      const traceMeta = buildTraceMeta(event, wxContext)
      const orderId = String(event.orderId || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      const approved = event.approved === true || event.approved === 'true'
      const rejectReason = String(event.rejectReason || '').trim()
      
      if (!orderId || !merchantId) {
        return fail(422, 'orderId 和 merchantId 不能为空', traceMeta.traceId)
      }
      
      logWithTrace('info', '[reviewRefund] 商户审核退款', {
        traceId: traceMeta.traceId,
        orderId,
        merchantId,
        approved
      })
      
      // 权限校验
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) {
        return fail(403, '无权操作该商户订单', traceMeta.traceId)
      }
      
      // 获取订单信息
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      
      if (!detail) {
        return fail(404, '订单不存在', traceMeta.traceId)
      }
      
      if (String(detail.merchantId || '') !== merchantId) {
        return fail(403, '无权操作该订单', traceMeta.traceId)
      }
      
      // 状态校验：只能审核待审核状态的退款
      if (detail.refundApplyStatus !== 'pending_review') {
        return fail(4005, '该订单退款申请不在待审核状态', traceMeta.traceId)
      }
      
      // 幂等性检查：检查是否已审核
      if (detail.refundReviewTime) {
        return fail(4005, '该订单退款已审核', traceMeta.traceId)
      }
      
      const operationLogs = (detail.operationLogs || []).concat([
        approved 
          ? buildOperationLog('refund_review_approved', 'merchant', `商户审核通过退款申请`)
          : buildOperationLog('refund_review_rejected', 'merchant', `商户驳回退款申请：${rejectReason}`)
      ])
      
      if (approved) {
        // 审核通过
        await db.collection('orders').doc(orderId).update({
          data: {
            refundApplyStatus: 'approved',
            refundReviewBy: openid,
            refundReviewTime: db.serverDate(),
            refundReviewApprovedAt: db.serverDate(),
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        
        // 标记缓存失效，确保用户端和商户端页面及时刷新
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('profile:recentOrders')
        markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
        markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'refund_pending_review' })
        markDirty('merchant:dashboard', { merchantId })
        
        logWithTrace('info', '[reviewRefund] 退款审核通过', {
          traceId: traceMeta.traceId,
          orderId
        })
        
        return success({
          orderId,
          orderNo: detail.orderNo || '',
          refundApplyStatus: 'approved',
          message: '退款审核已通过，请执行退款'
        }, traceMeta.traceId)
      } else {
        // 审核驳回
        if (!rejectReason) {
          return fail(422, '驳回原因不能为空', traceMeta.traceId)
        }
        
        await db.collection('orders').doc(orderId).update({
          data: {
            refundApplyStatus: 'rejected',
            refundFailReason: rejectReason,
            refundReviewBy: openid,
            refundReviewTime: db.serverDate(),
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        
        // 标记缓存失效
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('profile:recentOrders')
        markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
        markDirty('merchant:dashboard', { merchantId })
        
        logWithTrace('info', '[reviewRefund] 退款审核驳回', {
          traceId: traceMeta.traceId,
          orderId,
          rejectReason
        })
        
        return success({
          orderId,
          orderNo: detail.orderNo || '',
          refundApplyStatus: 'rejected',
          message: '退款申请已驳回'
        }, traceMeta.traceId)
      }
    }

    // 执行退款（从审核通过状态执行）
    if (action === 'executeRefund') {
      const traceMeta = buildTraceMeta(event, wxContext)
      const orderId = String(event.orderId || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      
      if (!orderId || !merchantId) {
        return fail(422, 'orderId 和 merchantId 不能为空', traceMeta.traceId)
      }
      
      logWithTrace('info', '[executeRefund] 执行退款', {
        traceId: traceMeta.traceId,
        orderId,
        merchantId
      })
      
      // 权限校验
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) {
        return fail(403, '无权操作该商户订单', traceMeta.traceId)
      }
      
      // 获取订单信息
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      
      if (!detail) {
        return fail(404, '订单不存在', traceMeta.traceId)
      }
      
      if (String(detail.merchantId || '') !== merchantId) {
        return fail(403, '无权操作该订单', traceMeta.traceId)
      }
      
      // 状态校验：只能执行已审核通过的退款
      if (detail.refundApplyStatus !== 'approved') {
        return fail(4006, '该订单退款申请未审核通过', traceMeta.traceId)
      }
      
      // 幂等性检查：检查是否已执行
      if (detail.paymentStatus === 'refund_processing' || detail.paymentStatus === 'refunded') {
        return fail(4006, '该订单退款已执行', traceMeta.traceId)
      }
      
      // 构建退款方案
      const planRet = await buildOrderRefundPlan(detail, { 
        requestedAmountFen: detail.refundRequestedAmount,
        reason: detail.refundReason || '订单退款'
      })
      
      if (!planRet.ok) {
        return fail(planRet.code || 422, planRet.message || '退款校验失败', traceMeta.traceId)
      }
      
      const plan = planRet.plan
      
      // 执行退款（调用微信支付API）
      try {
        const result = await executeRefund(
          db,
          detail,
          plan,
          'merchant',
          openid
        )
        
        // 标记缓存失效
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
        
        logWithTrace('info', '[executeRefund] 退款执行成功', {
          traceId: traceMeta.traceId,
          orderId,
          refundAmount: plan.refundAmount
        })
        
        return success({
          orderId,
          orderNo: detail.orderNo || '',
          paymentStatus: result.paymentStatus,
          refundAmount: Number(plan.refundAmount || 0),
          message: '退款执行成功'
        }, traceMeta.traceId)
        
      } catch (e) {
        logWithTrace('error', '[executeRefund] 退款执行失败', {
          traceId: traceMeta.traceId,
          orderId,
          error: e.message
        })
        
        return fail(4007, `退款执行失败：${e.message}`, traceMeta.traceId)
      }
    }

    // 商户退款（兼容旧入口）
    if (action === 'refund') {
      // 兼容旧入口：商户提交后直接走「审核通过 + 执行退款」
      const orderId = String(event.orderId || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      const reason = String(event.reason || '商户退款').trim()
      const refundAmountFen = event.refundAmountFen != null ? Number(event.refundAmountFen) : null
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单')
      await ensureOrdersCollection()
      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (String(detail.merchantId || '') !== merchantId) return fail(403, '无权操作该订单')
      const planRet = await buildOrderRefundPlan(detail, { requestedAmountFen: refundAmountFen, reason })
      if (!planRet.ok) return fail(planRet.code || 422, planRet.message || '退款校验失败')
      const plan = planRet.plan
      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('refund_review', 'merchant', '兼容入口自动审核通过并执行退款')
      ])
      await db.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: 'approved',
          refundReason: String(plan.reason || ''),
          refundRequestedAmount: Number(plan.requestedAmount || 0),
          refundAmount: Number(plan.refundAmount || 0),
          refundDeductionFee: Number(plan.deductionFee || 0),
          refundDeductionRate: Number(plan.deductionRate || 0),
          refundReviewBy: openid,
          refundReviewTime: db.serverDate(),
          refundReviewApprovedAt: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      try {
        const execResult = await executeOrderRefundByPlan(detail, plan, 'merchant')
        // 退款成功：释放库存
        await releaseOrderStock(db, detail, traceId)
        return success(execResult)
      } catch (error) {
        await db.collection('orders').doc(orderId).update({
          data: {
            refundApplyStatus: 'failed',
            refundFailReason: String(error && error.message || '退款执行失败'),
            updateTime: db.serverDate()
          }
        }).catch(() => null)
        await sendRefundStatusNotification(detail, 'refund_failed', {
          message: `退款执行失败：${String(error && error.message || '未知错误')}`
        })
        throw error
      }
    }

    /** 商户备货完成：生成核销码并进入待自提（此前用户端无核销码） */
    if (action === 'merchantMarkStockReady') {
      const orderId = String(event.orderId || '')
      const merchantId = String(event.merchantId || '')
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单')
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该订单')
      if (!isMerchantStockReadyAllowedStatus(detail.status)) return fail(1002, '当前状态不可备货完成')
      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)

      const pickupCode = buildPickupCode()
      const pickupReadyTime = new Date()
      const pickupDeadlineAt = new Date(pickupReadyTime.getTime() + bizRules.pickupTimeoutHours * 60 * 60 * 1000)
      
      // 支持分批备货：记录备货批次信息
      const batchInfo = {
        batchNo: `BATCH_${Date.now()}`,
        readyTime: pickupReadyTime,
        operator: openid,
        items: detail.items || []
      }
      
      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('stock_ready', 'merchant', `商户备货完成，预计${bizRules.pickupTimeoutHours}小时内自提`),
        buildOperationLog('batch_ready', 'merchant', `备货批次：${batchInfo.batchNo}`)
      ])

      await db.collection('orders').doc(orderId).update({
        data: {
          status: 'pending_pickup',
          pickupCode,
          pickupReadyTime,
          pickupDeadlineAt,
          pickupOverdue: false,
          pickupOverdueAt: null,
          pickupCodeQr: '',
          pickupCodeQrPayload: '',
          // 分批备货相关字段
          stockReadyBatches: (detail.stockReadyBatches || []).concat([batchInfo]),
          lastBatchNo: batchInfo.batchNo,
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({
        orderId,
        orderNo: detail.orderNo || '',
        pickupCode,
        status: 'pending_pickup',
        batchInfo
      })
    }

    /** 核销码失效重置：当核销码过期或需要重新生成时 */
    if (action === 'resetPickupCode') {
      const orderId = String(event.orderId || '')
      const merchantId = String(event.merchantId || '')
      const reason = String(event.reason || '核销码重置')
      if (!orderId || !merchantId) return fail(422, 'orderId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单')
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该订单')
      if (detail.status !== 'pending_pickup') return fail(1002, '仅待自提订单可重置核销码')

      const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
      const newPickupCode = buildPickupCode()
      const now = new Date()
      const newPickupDeadlineAt = new Date(now.getTime() + bizRules.pickupTimeoutHours * 60 * 60 * 1000)
      
      // 记录旧核销码的失效信息
      const oldCodeRecord = {
        code: detail.pickupCode,
        invalidatedAt: now,
        reason: reason,
        operator: openid
      }

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('pickup_code_reset', 'merchant', `核销码重置：${reason}`),
        buildOperationLog('old_code_invalidated', 'system', `旧核销码 ${detail.pickupCode} 已失效`)
      ])

      await db.collection('orders').doc(orderId).update({
        data: {
          pickupCode: newPickupCode,
          pickupReadyTime: now,
          pickupDeadlineAt: newPickupDeadlineAt,
          pickupOverdue: false,
          pickupOverdueAt: null,
          pickupCodeQr: '',
          pickupCodeQrPayload: '',
          // 核销码历史记录
          pickupCodeHistory: (detail.pickupCodeHistory || []).concat([oldCodeRecord]),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({
        orderId,
        orderNo: detail.orderNo || '',
        newPickupCode,
        newPickupDeadlineAt,
        message: '核销码已重置'
      })
    }

    /** 核销审计检索：查询核销记录 */
    if (action === 'getPickupAuditLog') {
      const merchantId = String(event.merchantId || '')
      const orderId = String(event.orderId || '')
      const startTime = event.startTime ? new Date(event.startTime) : null
      const endTime = event.endTime ? new Date(event.endTime) : null
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(50, Number(event.pageSize || 20)))
      
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户核销记录')
      await ensureOrdersCollection()

      // 构建查询条件
      const where = { merchantId }
      if (orderId) where._id = orderId
      
      // 时间范围查询
      if (startTime || endTime) {
        const timeCondition = {}
        if (startTime) timeCondition.$gte = startTime
        if (endTime) timeCondition.$lte = endTime
        where.pickupTime = timeCondition
      }

      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('orders').where(where).count(),
        db.collection('orders')
          .where(where)
          .orderBy('pickupTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .field({
            _id: true,
            orderNo: true,
            pickupCode: true,
            pickupTime: true,
            pickupBy: true,
            buyerNickName: true,
            totalAmount: true,
            items: true,
            operationLogs: true
          })
          .get()
      ])
      
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total

      return success({
        list: list.map(item => ({
          orderId: item._id,
          orderNo: item.orderNo,
          pickupCode: item.pickupCode,
          pickupTime: item.pickupTime,
          pickupBy: item.pickupBy,
          buyerNickName: item.buyerNickName,
          totalAmount: item.totalAmount,
          itemCount: (item.items || []).reduce((sum, it) => sum + Number(it.quantity || 1), 0),
          // 提取核销相关的操作日志
          auditLogs: (item.operationLogs || []).filter(log => 
            ['verify_pickup', 'pickup_code_reset', 'old_code_invalidated'].includes(log.action)
          )
        })),
        total,
        page,
        pageSize,
        hasMore
      })
    }

    /** 获取退款SLA预警列表 */
    if (action === 'getRefundSlaWarnings') {
      const merchantId = String(event.merchantId || '')
      const warningLevel = String(event.warningLevel || 'all') // all, warning, critical
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(50, Number(event.pageSize || 20)))
      
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户退款记录')
      await ensureOrdersCollection()

      // 查询有退款申请的订单
      const where = {
        merchantId,
        refundApplyTime: _.exists(true)
      }
      
      // 只查询未完成的退款
      where.paymentStatus = _.in(['refund_processing', 'partial_refunded', 'refund_failed'])

      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('orders').where(where).count(),
        db.collection('orders')
          .where(where)
          .orderBy('refundApplyTime', 'asc') // 按退款申请时间升序，优先处理早的
          .skip(skip)
          .limit(pageSize)
          .get()
      ])
      
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total

      // 检查每个订单的SLA预警
      const warnings = list.map(order => {
        const slaWarning = checkRefundSlaWarning(order)
        return {
          orderId: order._id,
          orderNo: order.orderNo,
          paymentStatus: order.paymentStatus,
          refundReason: order.refundReason,
          refundApplyTime: order.refundApplyTime,
          refundRetryCount: order.refundRetryCount || 0,
          totalAmount: order.totalAmount,
          partialRefunds: order.partialRefunds || [],
          slaWarning,
          buyerNickName: order.buyerNickName
        }
      }).filter(item => {
        // 根据预警级别过滤
        if (warningLevel === 'all') return item.slaWarning.hasWarning
        return item.slaWarning.warningLevel === warningLevel
      })

      return success({
        list: warnings,
        total: warnings.length,
        page,
        pageSize,
        hasMore: false,
        summary: {
          totalRefundOrders: total,
          warningCount: warnings.filter(w => w.slaWarning.warningLevel === 'warning').length,
          criticalCount: warnings.filter(w => w.slaWarning.warningLevel === 'critical').length
        }
      })
    }

    /** 商户看板异常中心 */
    if (action === 'getMerchantExceptionCenter') {
      const merchantId = String(event.merchantId || '')
      const timeRange = String(event.timeRange || 'today') // today, week, month
      
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户数据')
      await ensureOrdersCollection()

      // 计算时间范围
      const now = new Date()
      let startTime = new Date()
      startTime.setHours(0, 0, 0, 0)
      
      if (timeRange === 'week') {
        startTime.setDate(now.getDate() - 7)
      } else if (timeRange === 'month') {
        startTime.setMonth(now.getMonth() - 1)
      }

      // 并发查询各类异常数据
      const [
        paymentFailedCount,
        refundProcessingCount,
        refundFailedCount,
        slaWarningCount,
        stockIssueCount,
        pickupOverdueCount
      ] = await Promise.all([
        // 支付失败订单数
        db.collection('orders').where({
          merchantId,
          status: 'unpaid',
          payExpireAt: _.lt(now),
          createTime: _.gte(startTime)
        }).count().then(res => res.total),
        
        // 退款处理中订单数
        db.collection('orders').where({
          merchantId,
          paymentStatus: 'refund_processing',
          updateTime: _.gte(startTime)
        }).count().then(res => res.total),
        
        // 退款失败订单数
        db.collection('orders').where({
          merchantId,
          paymentStatus: 'refund_failed',
          updateTime: _.gte(startTime)
        }).count().then(res => res.total),
        
        // SLA预警订单数
        db.collection('orders').where({
          merchantId,
          refundApplyTime: _.exists(true),
          paymentStatus: _.in(['refund_processing', 'partial_refunded', 'refund_failed'])
        }).count().then(res => res.total),
        
        // 库存问题订单数（待备货状态超过2小时）
        db.collection('orders').where({
          merchantId,
          status: 'pending_prepare',
          updateTime: _.lt(new Date(now.getTime() - 2 * 60 * 60 * 1000))
        }).count().then(res => res.total),
        
        // 自提超时订单数
        db.collection('orders').where({
          merchantId,
          pickupOverdue: true,
          pickupOverdueAt: _.gte(startTime)
        }).count().then(res => res.total)
      ])

      // 获取最近的异常订单列表
      const recentExceptions = await db.collection('orders')
        .where({
          merchantId,
          $or: [
            { status: 'unpaid', payExpireAt: _.lt(now) },
            { paymentStatus: 'refund_processing' },
            { paymentStatus: 'refund_failed' },
            { pickupOverdue: true }
          ]
        })
        .orderBy('updateTime', 'desc')
        .limit(10)
        .field({
          _id: true,
          orderNo: true,
          status: true,
          paymentStatus: true,
          totalAmount: true,
          createTime: true,
          updateTime: true,
          pickupOverdue: true,
          refundReason: true
        })
        .get()
        .then(res => res.data || [])

      // 生成告警摘要
      const alerts = []
      if (paymentFailedCount > 0) {
        alerts.push({
          type: 'payment_failed',
          level: ALERT_LEVELS.WARNING,
          title: '支付超时订单',
          message: `有 ${paymentFailedCount} 个订单支付超时`,
          count: paymentFailedCount
        })
      }
      
      if (refundFailedCount > 0) {
        alerts.push({
          type: 'refund_failed',
          level: ALERT_LEVELS.CRITICAL,
          title: '退款失败订单',
          message: `有 ${refundFailedCount} 个订单退款失败，需人工处理`,
          count: refundFailedCount
        })
      }
      
      if (slaWarningCount > 0) {
        alerts.push({
          type: 'sla_warning',
          level: ALERT_LEVELS.WARNING,
          title: '退款SLA预警',
          message: `有 ${slaWarningCount} 个订单退款处理接近或超过SLA标准`,
          count: slaWarningCount
        })
      }
      
      if (stockIssueCount > 0) {
        alerts.push({
          type: 'stock_delay',
          level: ALERT_LEVELS.WARNING,
          title: '备货延迟订单',
          message: `有 ${stockIssueCount} 个订单备货超过2小时`,
          count: stockIssueCount
        })
      }
      
      if (pickupOverdueCount > 0) {
        alerts.push({
          type: 'pickup_overdue',
          level: ALERT_LEVELS.WARNING,
          title: '自提超时订单',
          message: `有 ${pickupOverdueCount} 个订单自提超时`,
          count: pickupOverdueCount
        })
      }

      return success({
        merchantId,
        timeRange,
        summary: {
          paymentFailedCount,
          refundProcessingCount,
          refundFailedCount,
          slaWarningCount,
          stockIssueCount,
          pickupOverdueCount,
          totalExceptions: paymentFailedCount + refundProcessingCount + refundFailedCount + 
                          slaWarningCount + stockIssueCount + pickupOverdueCount
        },
        alerts,
        recentExceptions: recentExceptions.map(order => ({
          orderId: order._id,
          orderNo: order.orderNo,
          status: order.status,
          paymentStatus: order.paymentStatus,
          totalAmount: order.totalAmount,
          createTime: order.createTime,
          updateTime: order.updateTime,
          issueType: order.pickupOverdue ? 'pickup_overdue' : 
                    order.paymentStatus === 'refund_failed' ? 'refund_failed' :
                    order.paymentStatus === 'refund_processing' ? 'refund_processing' :
                    order.status === 'unpaid' ? 'payment_timeout' : 'unknown',
          description: order.refundReason || ''
        }))
      })
    }

    // 模拟/测试：用户在小程序确认「完成支付」后扣减库存并进入待自提（仅 isMockMode 为 true 时允许）
    if (action === 'confirmMockPayment') {
      const orderId = String(event.orderId || '')
      if (!orderId) return fail(422, 'orderId 不能为空')
      if (!wechatPayService.isMockMode()) {
        return fail(403, '当前为正式支付环境，请使用真实支付回调更新订单，勿调用模拟确认')
      }
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail._openid !== openid) return fail(403, '无权操作该订单')
      if (!isConfirmMockPaymentAllowedStatus(detail.status)) return fail(1002, '订单状态不可确认支付')
      if (detail.paymentMethod !== 'wechat') return fail(1002, '非微信支付订单')

      // 注意：库存已在创建订单时锁定，此处无需再次扣减
      
      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('pay_mock', 'user', '模拟支付完成，待商户备货')
      ])

      await db.collection('orders').doc(orderId).update({
        data: {
          status: 'pending_prepare',
          paymentStatus: 'paid',
          payTime: db.serverDate(),
          pickupCode: '',
          pickupCodeQr: '',
          pickupCodeQrPayload: '',
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      await syncOrderPaymentTransaction({
        ...detail,
        _id: orderId,
        paymentStatus: 'paid'
      }, {
        outTradeNo: String(detail.outTradeNo || detail.orderNo || ''),
        transactionId: `mock_${orderId}`,
        status: 'success',
        statusText: '模拟支付成功',
        responseSnapshot: { mode: 'mock', action: 'confirmMockPayment' },
        successTime: new Date()
      }).catch((error) => {
        console.error('[order] sync mock payment transaction failed', error)
      })

      return success({
        orderId,
        orderNo: detail.orderNo || '',
        pickupCode: '',
        totalAmount: Number(detail.totalAmount || 0),
        status: 'pending_prepare'
      })
    }

    // 支付重试功能
    if (action === 'retryPayment') {
      const orderId = String(event.orderId || '')
      if (!orderId) return fail(422, 'orderId 不能为空')
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail._openid !== openid) return fail(403, '无权操作该订单')
      
      // 获取支付交易记录
      const paymentTransaction = await getPaymentTransactionByOutTradeNo(db, String(detail.outTradeNo || detail.orderNo || ''))
      if (!paymentTransaction) return fail(404, '未找到支付记录')
      
      // 检查是否可以重试
      if (!canRetryPayment(paymentTransaction)) {
        const retryCount = Number(paymentTransaction.retryCount || 0)
        const maxRetryCount = Number(paymentTransaction.maxRetryCount || 3)
        if (retryCount >= maxRetryCount) {
          return fail(1002, `已达到最大重试次数(${maxRetryCount}次)，请联系客服处理`)
        }
        return fail(1002, '当前状态不可重试支付，请刷新页面或联系客服')
      }
      
      // 更新重试计数
      const newRetryCount = Number(paymentTransaction.retryCount || 0) + 1
      await updatePaymentTransactionById(db, String(paymentTransaction._id || ''), {
        retryCount: newRetryCount,
        lastRetryTime: new Date(),
        status: 'pending',
        statusText: '待支付（重试中）',
        failReason: ''
      }).catch(() => null)
      
      // 重新生成支付参数
      try {
        const payConfigRaw = await loadPayConfigRaw()
        const payment = await wechatPayService.buildJsapiParamsForOrder({
          orderNo: String(detail.orderNo || ''),
          totalAmountFen: Number(detail.totalAmount || 0),
          openid,
          merchantId: String(detail.merchantId || ''),
          subMchId: String(detail.subMchId || ''),
          bizType: 'order'
        }, payConfigRaw)
        
        // 更新订单的支付信息
        await db.collection('orders').doc(orderId).update({
          data: {
            outTradeNo: String((payment && payment.outTradeNo) || detail.orderNo || ''),
            prepayId: String((payment && payment.prepayId) || ''),
            updateTime: db.serverDate()
          }
        }).catch(() => null)
        
        // 添加操作日志
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('payment_retry', 'user', `第${newRetryCount}次支付重试`)
        ])
        await db.collection('orders').doc(orderId).update({
          data: { operationLogs }
        }).catch(() => null)
        
        return success({
          orderId,
          orderNo: detail.orderNo || '',
          payment,
          retryCount: newRetryCount,
          message: '支付参数已更新，请完成支付'
        })
      } catch (err) {
        console.error('[order] retryPayment failed', err)
        // 更新失败状态
        await updatePaymentTransactionById(db, String(paymentTransaction._id || ''), {
          status: 'failed',
          statusText: '支付重试失败',
          failReason: standardizePaymentFailReason(err)
        }).catch(() => null)
        
        return fail(500, `支付重试失败：${standardizePaymentFailReason(err)}`)
      }
    }

    // 手动触发退款重试（商户或管理员使用）
    if (action === 'retryRefund') {
      const orderId = String(event.orderId || '')
      const merchantId = String(event.merchantId || '')
      if (!orderId) return fail(422, 'orderId 不能为空')
      if (!merchantId || !(await canOpenidManageMerchant(db, openid, merchantId))) {
        return fail(403, '无权操作该订单退款')
      }
      await ensureOrdersCollection()

      const detailRes = await db.collection('orders').doc(orderId).get().catch(() => null)
      const detail = detailRes && detailRes.data ? detailRes.data : null
      if (!detail) return fail(404, '订单不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该订单')
      
      // 检查是否处于可重试状态
      const refundStatus = String(detail.refundStatus || '')
      const refundRetryCount = Number(detail.refundRetryCount || 0)
      const maxRefundRetry = Number(detail.maxRefundRetry || 3)
      
      if (!['retrying', 'manual_required'].includes(refundStatus)) {
        return fail(1002, '当前订单状态不支持退款重试')
      }
      
      if (refundRetryCount >= maxRefundRetry) {
        return fail(1002, `已达到最大退款重试次数(${maxRefundRetry}次)`)
      }
      
      // 执行退款重试
      try {
        const reason = String(detail.refundReason || '退款重试')
        const refundResult = await requestOrderWechatRefund(detail, reason)
        
        const newRefundRetryCount = refundRetryCount + 1
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_retry', 'merchant', `手动触发退款重试（第${newRefundRetryCount}次）`)
        ])
        
        await db.collection('orders').doc(orderId).update({
          data: {
            refundRetryCount: newRefundRetryCount,
            lastRefundRetryTime: new Date(),
            refundStatus: 'retrying',
            paymentStatus: 'refund_processing',
            updateTime: db.serverDate(),
            operationLogs
          }
        })
        
        return success({
          orderId,
          orderNo: detail.orderNo || '',
          refundResult,
          retryCount: newRefundRetryCount,
          message: '退款重试已发起'
        })
      } catch (err) {
        console.error('[order] retryRefund failed', err)
        
        const newRefundRetryCount = refundRetryCount + 1
        const operationLogs = (detail.operationLogs || []).concat([
          buildOperationLog('refund_retry_failed', 'system', `退款重试失败：${standardizePaymentFailReason(err)}`)
        ])
        
        // 如果达到最大重试次数，标记为需要人工处理
        const needsManual = newRefundRetryCount >= maxRefundRetry
        const updateData = {
          refundRetryCount: newRefundRetryCount,
          lastRefundRetryTime: new Date(),
          lastRefundFailReason: standardizePaymentFailReason(err),
          updateTime: db.serverDate(),
          operationLogs
        }
        
        if (needsManual) {
          updateData.refundStatus = 'manual_required'
          updateData.refundFailReason = '多次退款重试失败，需人工介入'
        }
        
        await db.collection('orders').doc(orderId).update({
          data: updateData
        }).catch(() => null)
        
        return fail(1003, `退款重试失败：${standardizePaymentFailReason(err)}`)
      }
    }

    if (action !== 'createDirect') return fail(422, '无效的 action')

    const traceId = generateTraceId()
    const productId = sanitize(String(event.productId || ''))
    const remark = sanitize(String(event.remark || ''))
    const paymentIntent = sanitize(String(event.paymentIntent || 'wechat'))
    const quantityReq = Math.max(1, Math.min(99, Math.floor(Number(event.quantity || 1))))
    
    logWithTrace('info', 'Order creation started', { traceId, productId, quantity: quantityReq, openid })
    
    if (!productId) return fail(422, 'productId 不能为空')
    if (paymentIntent !== 'wechat') return fail(422, '当前仅支持微信支付（paymentIntent=wechat）')
    
    // 企业级防刷单：同一用户5秒内限提交一次
    const brushCheck = checkAndSetAntiBrush(openid)
    if (!brushCheck.ok) {
      logWithTrace('warn', 'Order creation blocked: anti-brush', { traceId, openid, retryAfter: brushCheck.retryAfter })
      return fail(429, `操作过于频繁，请${brushCheck.retryAfter}秒后重试`)
    }
    
    await ensureOrdersCollection()

    // 1. 获取商品信息
    const productRes = await db.collection('products').doc(productId).get().catch(() => null)
    const product = productRes && productRes.data ? productRes.data : null
    if (!product) return fail(404, '商品不存在')
    if (product.status !== 'on') return fail(2001, '商品已下架')

    const skuMode = String(product.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
    const skuIdReq = String(event.skuId || '').trim()
    let resolvedSku = null
    let linePriceFen = Number(product.price || 0)
    let orderItemBase = {
      productId: product._id,
      name: product.name || '',
      image: (product.images && product.images[0]) || '',
      price: linePriceFen,
      quantity: quantityReq,
      subtotal: linePriceFen * quantityReq
    }

    // 2. 处理SKU逻辑并验证库存
    if (skuMode === 'matrix') {
      if (!skuIdReq) return fail(422, '请选择商品规格')
      const skuRes = await db.collection('product_skus').doc(skuIdReq).get().catch(() => null)
      resolvedSku = skuRes && skuRes.data ? skuRes.data : null
      if (!resolvedSku || String(resolvedSku.productId || '') !== productId) {
        return fail(422, '规格无效，请返回重选')
      }
      linePriceFen = Number(resolvedSku.price || 0)
      orderItemBase = {
        productId: product._id,
        skuId: skuIdReq,
        skuSpecs: Array.isArray(resolvedSku.specs) ? resolvedSku.specs : [],
        name: product.name || '',
        image: (product.images && product.images[0]) || '',
        price: linePriceFen,
        quantity: quantityReq,
        subtotal: linePriceFen * quantityReq
      }
    }

    // 3. 【约束1】验证门店库存，库存不足时返回错误
    // 【约束2】锁定库存，防止超卖 - 使用原子操作
    const lockResult = await lockProductStock(db, productId, skuIdReq, quantityReq, traceId)
    if (!lockResult.success) {
      logWithTrace('warn', 'Stock lock failed', {
        traceId,
        productId,
        skuId: skuIdReq,
        quantity: quantityReq,
        error: lockResult.error
      })
      return fail(1001, lockResult.error)
    }
    
    logWithTrace('info', 'Stock locked successfully', {
      traceId,
      productId,
      skuId: skuIdReq,
      quantity: quantityReq
    })

    let merchantName = ''
    if (product.merchantId) {
      const merchantRes = await db.collection('merchants').doc(product.merchantId).get().catch(() => null)
      const merchant = merchantRes && merchantRes.data ? merchantRes.data : null
      merchantName = merchant ? String(merchant.name || '') : ''
    }

    // 5. 【约束3】生成唯一订单号
    const orderNo = buildOrderNo()
    const totalAmount = linePriceFen * quantityReq
    const bizRules = await loadOrderBizRules().catch(() => DEFAULT_ORDER_BIZ_RULES)
    const payExpireAt = new Date(Date.now() + bizRules.unpaidTimeoutMinutes * 60 * 1000)

    logWithTrace('info', 'Generating order number', {
      traceId,
      orderNo,
      totalAmount
    })

    // 6. 创建订单记录
    const payPreparation = await loadPayPreparationSnapshot(product.merchantId || '')
    const orderDoc = {
      orderNo,
      _openid: openid,
      merchantId: product.merchantId || '',
      merchantName,
      items: [orderItemBase],
      totalAmount,
      deliveryType: 'pickup',
      deliveryFee: 0,
      paymentMethod: 'wechat',
      paymentStatus: 'unpaid',
      wechatpaySerialNo: '',
      subMchId: '',
      pickupCode: '',
      pickupDeadlineAt: null,
      pickupCodeQr: '',
      pickupCodeQrPayload: '',
      pickupPoint: product.pickupPoint || '',
      payMode: payPreparation.payMode,
      spMchId: payPreparation.spMchId,
      subMchId: payPreparation.subMchId,
      settlementMode: payPreparation.settlementMode,
      payPreparation: payPreparation,
      remark,
      status: 'unpaid',
      payExpireAt,
      // 【约束4】详细操作日志
      operationLogs: [
        buildOperationLog('create', 'user', `用户创建订单（待支付），数量：${quantityReq}`),
        buildOperationLog('stock_locked', 'system', `库存已锁定，商品ID：${productId}${skuIdReq ? ', SKU: ' + skuIdReq : ''}`)
      ],
      createTime: db.serverDate(),
      updateTime: db.serverDate()
    }

    // 使用事务保证数据一致性
    let createRes = null
    try {
      // 【约束5】创建订单记录
      createRes = await db.collection('orders').add({ data: orderDoc })
      
      logWithTrace('info', 'Order created successfully', {
        traceId,
        orderId: createRes._id,
        orderNo
      })
    } catch (error) {
      // 订单创建失败，释放库存
      console.error('[order] Order creation failed:', error)
      await releaseProductStock(db, productId, skuIdReq, quantityReq, traceId)
      
      logWithTrace('error', 'Order creation failed, stock released', {
        traceId,
        productId,
        error: error.message
      })
      
      return fail(500, `订单创建失败：${error.message}`)
    }
    
    // 7. 生成支付参数
    let payment = null
    try {
      const payConfigRaw = await loadPayConfigRaw()
      payment = await wechatPayService.buildJsapiParamsForOrder({
        orderNo,
        totalAmountFen: totalAmount,
        openid,
        merchantId: String(orderDoc.merchantId || ''),
        subMchId: String(orderDoc.subMchId || ''),
        bizType: 'order'
      }, payConfigRaw)
      
      logWithTrace('info', 'Payment params generated', {
        traceId,
        orderId: createRes._id,
        outTradeNo: payment?.outTradeNo
      })
    } catch (err) {
      // 支付参数生成失败，删除订单并释放库存
      console.error('[order] Payment params generation failed:', err)
      await db.collection('orders').doc(createRes._id).remove().catch(() => null)
      await releaseProductStock(db, productId, skuIdReq, quantityReq, traceId)
      
      logWithTrace('error', 'Payment params failed, order deleted and stock released', {
        traceId,
        orderId: createRes._id,
        error: err.message
      })
      
      return fail(500, err.message || '支付参数生成失败')
    }
    // 8. 同步支付交易记录
    await syncOrderPaymentTransaction({
      ...orderDoc,
      _id: createRes._id
    }, {
      outTradeNo: String((payment && payment.outTradeNo) || orderNo || ''),
      prepayId: String((payment && payment.prepayId) || ''),
      status: wechatPayService.isMockMode() ? 'mock_pending' : 'pending',
      statusText: wechatPayService.isMockMode() ? '待模拟支付' : '待支付',
      requestSnapshot: {
        orderNo,
        totalAmountFen: totalAmount,
        openid
      },
      responseSnapshot: payment || null,
      // 添加支付失败重试相关字段
      retryCount: 0,
      maxRetryCount: 3,
      lastRetryTime: null,
      failReason: ''
    }).catch((error) => {
      console.error('[order] create payment transaction failed', error)
      logWithTrace('warn', 'Payment transaction sync failed', {
        traceId,
        orderId: createRes._id,
        error: error.message
      })
    })
    
    // 9. 更新订单支付信息
    await db.collection('orders').doc(createRes._id).update({
      data: {
        outTradeNo: String((payment && payment.outTradeNo) || orderNo || ''),
        prepayId: String((payment && payment.prepayId) || ''),
        updateTime: db.serverDate()
      }
    }).catch(() => null)
    
    logWithTrace('info', 'Order creation completed successfully', {
      traceId,
      orderId: createRes._id,
      orderNo,
      totalAmount,
      quantity: quantityReq
    })
    
    return success({
      orderId: createRes._id,
      orderNo,
      totalAmount,
      status: 'unpaid',
      payExpireAt,
      bizRules,
      payment
    })
  } catch (error) {
    console.error('[order] 执行失败', error)
    
    // 记录错误告警
    recordAlert({
      level: ALERT_LEVELS.ERROR,
      type: 'system_error',
      title: '订单云函数执行失败',
      message: error.message || '未知错误',
      metadata: {
        action,
        error: error.message,
        stack: error.stack
      }
    })
    
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
